#!/usr/bin/env bash
# Last. Deletes every TheraBrief resource. With no argument it is a DRY RUN: it lists what it found
# and the commands it would run, and changes nothing. It deletes only with both:
# DRY_RUN=0 99-teardown.sh --yes <account-id>
# Anything already gone is skipped, so it is safe to re-run. The budget alarm is left in place.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

if [[ $# -eq 0 ]]; then
  DRY_RUN=1
elif [[ $# -eq 2 && $1 == --yes ]]; then
  [[ $2 == "$EXPECTED_ACCOUNT_ID" ]] || die "--yes must be followed by the account ID from deploy.env"
else
  die "usage: $0 [--yes <account-id>]"
fi
check_identity
if is_dry; then
  info "DRY RUN: nothing is deleted. To delete everything: DRY_RUN=0 $0 --yes <account-id>"
fi

# 1. Instances, then wait until they are gone.
instances=$(lookup aws ec2 describe-instances --filters "Name=tag:Project,Values=$PROJECT" \
  Name=instance-state-name,Values=pending,running,stopping,stopped,shutting-down \
  --query 'Reservations[].Instances[].InstanceId' --output text)
if [[ -n $instances ]]; then
  info "found instances: $instances"
  # shellcheck disable=SC2086 # one word per instance id
  run aws ec2 terminate-instances --instance-ids $instances --query 'TerminatingInstances[].InstanceId' --output text
  # shellcheck disable=SC2086
  run aws ec2 wait instance-terminated --instance-ids $instances
else
  info "no instances"
fi

# 2. Elastic IP, then security group (its network interface can take a minute to go away).
allocs=$(lookup aws ec2 describe-addresses --filters "Name=tag:Project,Values=$PROJECT" \
  --query 'Addresses[].AllocationId' --output text)
for alloc in $allocs; do
  info "found Elastic IP $alloc"
  run aws ec2 release-address --allocation-id "$alloc"
done
[[ -n $allocs ]] || info "no Elastic IP"

delete_sg() {
  local sg=$1 try
  if is_dry; then
    run aws ec2 delete-security-group --group-id "$sg" --query Return --output text
    return
  fi
  for try in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if exists DependencyViolation aws ec2 delete-security-group --group-id "$sg"; then return; fi
    info "security group $sg still in use, retrying ($try/12)"
    sleep 10
  done
  die "could not delete security group $sg"
}
sgs=$(lookup aws ec2 describe-security-groups --filters "Name=tag:Project,Values=$PROJECT" \
  --query 'SecurityGroups[].GroupId' --output text)
for sg in $sgs; do
  info "found security group $sg"
  delete_sg "$sg"
done
[[ -n $sgs ]] || info "no security group"

# 3. IAM: instance profile, then the instance role's policies, then the role.
if exists NoSuchEntity aws iam get-instance-profile --instance-profile-name "$PROFILE_NAME"; then
  info "found instance profile $PROFILE_NAME"
  roles=$(lookup aws iam get-instance-profile --instance-profile-name "$PROFILE_NAME" \
    --query 'InstanceProfile.Roles[].RoleName' --output text)
  for role in $roles; do
    run aws iam remove-role-from-instance-profile --instance-profile-name "$PROFILE_NAME" --role-name "$role"
  done
  run aws iam delete-instance-profile --instance-profile-name "$PROFILE_NAME"
else
  info "no instance profile"
fi
# delete_role NAME: its inline and attached policies first, then the role.
delete_role() {
  local role=$1 inline attached policy arn
  if ! exists NoSuchEntity aws iam get-role --role-name "$role"; then
    info "no role $role"
    return
  fi
  info "found role $role"
  inline=$(lookup aws iam list-role-policies --role-name "$role" --query PolicyNames --output text)
  for policy in $inline; do
    run aws iam delete-role-policy --role-name "$role" --policy-name "$policy"
  done
  attached=$(lookup aws iam list-attached-role-policies --role-name "$role" \
    --query 'AttachedPolicies[].PolicyArn' --output text)
  for arn in $attached; do
    run aws iam detach-role-policy --role-name "$role" --policy-arn "$arn"
  done
  run aws iam delete-role --role-name "$role"
}
delete_role "$ROLE_NAME"

# 3b. GitHub CD (M4.4): the deploy role, then the OIDC provider, but only if it is tagged as ours.
# An account has one provider per URL, and another project may use it: an untagged one stays.
delete_role "$GITHUB_ROLE_NAME"
if exists NoSuchEntity aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN"; then
  owner=$(lookup aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN" \
    --query "Tags[?Key=='Project'].Value | [0]" --output text)
  if [[ $owner == "$PROJECT" ]]; then
    info "found OIDC provider $OIDC_HOST"
    run aws iam delete-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN"
  else
    info "OIDC provider $OIDC_HOST is not tagged Project=$PROJECT: left in place"
  fi
else
  info "no OIDC provider"
fi

# 4. Bucket: every object version and delete marker first, then the bucket.
owner=(--expected-bucket-owner "$EXPECTED_ACCOUNT_ID")
if exists '\(404\)|Not Found|NoSuchBucket' aws s3api head-bucket --bucket "$BUCKET" "${owner[@]}"; then
  info "found bucket $BUCKET"
  if is_dry; then
    # shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
    count=$(lookup aws s3api list-object-versions --bucket "$BUCKET" "${owner[@]}" \
      --query 'length([Versions || `[]`, DeleteMarkers || `[]`][])' --output text)
    echo "[dry-run] delete ${count:-0} object versions and delete markers (aws s3api delete-objects, 500 per call)" >&2
  else
    while :; do
      # shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
      batch=$(lookup aws s3api list-object-versions --bucket "$BUCKET" "${owner[@]}" --max-items 500 \
        --query '{Objects: [Versions || `[]`, DeleteMarkers || `[]`][].{Key: Key, VersionId: VersionId}, Quiet: `true`}' \
        --output json)
      [[ $batch == *'"Key"'* ]] || break
      run aws s3api delete-objects --bucket "$BUCKET" "${owner[@]}" --delete "$batch" >/dev/null
    done
  fi
  run aws s3api delete-bucket --bucket "$BUCKET" "${owner[@]}"
else
  info "no bucket"
fi

# 5. Tables.
for table in "${TABLES[@]}"; do
  if exists ResourceNotFoundException aws dynamodb describe-table --table-name "$table"; then
    info "found table $table"
    run aws dynamodb delete-table --table-name "$table" --query TableDescription.TableStatus --output text
    run aws dynamodb wait table-not-exists --table-name "$table"
  else
    info "no table $table"
  fi
done

# 6. Secrets, without the recovery window, so a fresh setup can reuse the names at once.
for secret in "$SECRET_NAME" "$APP_SECRET_NAME" "$DB_SECRET_NAME"; do
  if exists ResourceNotFoundException aws secretsmanager describe-secret --secret-id "$secret"; then
    info "found secret $secret"
    run aws secretsmanager delete-secret --secret-id "$secret" --force-delete-without-recovery \
      --query Name --output text
  else
    info "no secret $secret"
  fi
done

# 7. Transcription jobs named therabrief-*. They cost nothing to keep, so they come after everything that
# does: a missing Transcribe permission then leaves nothing billable behind.
jobs=$(lookup aws transcribe list-transcription-jobs --job-name-contains "$PROJECT-" \
  --query 'TranscriptionJobSummaries[].TranscriptionJobName' --output text)
found_jobs=0
for job in $jobs; do
  # "contains" also matches a name that only has the prefix in the middle.
  [[ $job == "$PROJECT"-* ]] || continue
  found_jobs=1
  info "found transcription job $job"
  run aws transcribe delete-transcription-job --transcription-job-name "$job"
done
(( found_jobs )) || info "no transcription jobs"

# 8. No volume may be left behind (the instance disk is deleted on terminate).
volumes=$(lookup aws ec2 describe-volumes --filters "Name=tag:Project,Values=$PROJECT" \
  Name=status,Values=creating,available,in-use,error --query 'Volumes[].VolumeId' --output text)
if [[ -n $volumes ]]; then
  if is_dry; then
    info "volumes now: $volumes (deleted with their instance)"
  else
    warn "volumes left: $volumes. Delete them in the console or with: aws ec2 delete-volume --volume-id <id>"
  fi
else
  info "no volumes left"
fi

info "Cognito is not deleted here: cognito-teardown.sh deletes the user pool, its IAM user and the access key"
info "manual step: this script does not touch ECR, check the ECR console yourself for old repositories"
if is_dry; then
  info "DRY RUN finished: nothing was deleted"
else
  info "teardown finished. The budget alarm is left in place"
fi
