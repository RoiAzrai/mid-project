#!/usr/bin/env bash
# Step 4 (free). Instance role therabrief-ec2: trust policy, inline policy therabrief-ec2-app
# (deploy/iam/instance-policy.json), AmazonSSMManagedInstanceCore, and the instance profile.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

check_identity

# The committed JSON uses the placeholders ACCT and BUCKET; the real values exist only in this temp file.
policy_file=$(mktemp)
trap 'rm -f "$policy_file"' EXIT
sed -e "s/\bACCT\b/$EXPECTED_ACCOUNT_ID/g" -e "s/\bBUCKET\b/$BUCKET/g" \
  "$DEPLOY_DIR/iam/instance-policy.json" >"$policy_file"
if grep -Eq '\b(ACCT|BUCKET)\b' "$policy_file"; then die "a placeholder is left in the instance policy"; fi

if exists NoSuchEntity aws iam get-role --role-name "$ROLE_NAME"; then
  info "role $ROLE_NAME exists: trust policy rewritten"
  run aws iam update-assume-role-policy --role-name "$ROLE_NAME" \
    --policy-document "file://$DEPLOY_DIR/iam/instance-trust.json"
else
  info "creating role $ROLE_NAME"
  run aws iam create-role --role-name "$ROLE_NAME" \
    --description "TheraBrief EC2 instance: app data, ECR pull, the dev secret, SSM" \
    --assume-role-policy-document "file://$DEPLOY_DIR/iam/instance-trust.json" \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$ROLE_NAME" --query Role.RoleName --output text
fi

# Both calls overwrite safely.
run aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "$ROLE_POLICY_NAME" \
  --policy-document "file://$policy_file"
run aws iam attach-role-policy --role-name "$ROLE_NAME" --policy-arn "$SSM_CORE_POLICY_ARN"

if exists NoSuchEntity aws iam get-instance-profile --instance-profile-name "$PROFILE_NAME"; then
  info "instance profile $PROFILE_NAME exists"
  roles=$(lookup aws iam get-instance-profile --instance-profile-name "$PROFILE_NAME" \
    --query 'InstanceProfile.Roles[].RoleName' --output text)
else
  info "creating instance profile $PROFILE_NAME"
  run aws iam create-instance-profile --instance-profile-name "$PROFILE_NAME" \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$PROFILE_NAME" \
    --query InstanceProfile.InstanceProfileName --output text
  run aws iam wait instance-profile-exists --instance-profile-name "$PROFILE_NAME"
  roles=""
fi
# An instance profile holds at most one role.
if [[ $roles != "$ROLE_NAME" ]]; then
  run aws iam add-role-to-instance-profile --instance-profile-name "$PROFILE_NAME" --role-name "$ROLE_NAME"
fi

info "IAM done. IAM changes take a few seconds to reach EC2: wait about 15 seconds before 50-ec2.sh"
