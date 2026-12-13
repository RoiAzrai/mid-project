#!/usr/bin/env bash
# Step 4 (free). Instance role therabrief-ec2: trust policy, inline policy therabrief-ec2-app
# (deploy/iam/instance-policy.json), AmazonSSMManagedInstanceCore, and the instance profile.
# Needs BEDROCK_CHAT_MODEL_ID and BEDROCK_EMBEDDING_MODEL_ID in deploy.env. BEDROCK_FALLBACK_CHAT_MODEL_ID
# (optional) is a second chat model that stays allowed, so going back to it is one app setting.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

# Bedrock: the instance may call exactly the two models in deploy.env, never a pattern. Checked before
# any AWS call. A us. inference profile also needs its model in this region and in every destination
# region of the profile (BEDROCK_PROFILE_REGIONS). Other profile kinds are not supported.
for key in BEDROCK_CHAT_MODEL_ID BEDROCK_EMBEDDING_MODEL_ID; do
  [[ -n ${!key:-} ]] || die "$key is not set in $DEPLOY_ENV (deploy/README.md, Bedrock)"
  [[ ${!key} =~ ^[a-z0-9][a-z0-9.:-]*$ ]] || die "$key must be a model ID or a us. inference profile ID, not an ARN or a pattern"
  [[ ! ${!key} =~ ^(eu|apac|global)\. ]] || die "$key: only a model ID or a us. inference profile is supported"
done
model_keys=(BEDROCK_CHAT_MODEL_ID BEDROCK_EMBEDDING_MODEL_ID)
if [[ -n ${BEDROCK_FALLBACK_CHAT_MODEL_ID:-} ]]; then
  key=BEDROCK_FALLBACK_CHAT_MODEL_ID
  [[ ${!key} =~ ^[a-z0-9][a-z0-9.:-]*$ ]] || die "$key must be a model ID or a us. inference profile ID, not an ARN or a pattern"
  [[ ! ${!key} =~ ^(eu|apac|global)\. ]] || die "$key: only a model ID or a us. inference profile is supported"
  model_keys+=("$key")
fi
bedrock_arns=()
for key in "${model_keys[@]}"; do
  id=${!key}
  if [[ $id != us.* ]]; then
    bedrock_arns+=("arn:aws:bedrock:$AWS_REGION::foundation-model/$id")
    continue
  fi
  read -ra regions <<<"${BEDROCK_PROFILE_REGIONS:-}"
  (( ${#regions[@]} )) || die "$key is an inference profile: set BEDROCK_PROFILE_REGIONS in $DEPLOY_ENV"
  bedrock_arns+=("arn:aws:bedrock:$AWS_REGION:$EXPECTED_ACCOUNT_ID:inference-profile/$id")
  for region in "$AWS_REGION" "${regions[@]}"; do
    [[ $region =~ ^us-[a-z]+-[0-9]+$ ]] || die "BEDROCK_PROFILE_REGIONS must list US region names, such as us-east-2"
    bedrock_arns+=("arn:aws:bedrock:$region::foundation-model/${id#us.}")
  done
done
bedrock_resources=$(printf '"%s"\n' "${bedrock_arns[@]}" | sort -u | paste -sd, -)

# The role allows the models in deploy.env; the app calls the ones in app.env.ec2.
for key in BEDROCK_CHAT_MODEL_ID BEDROCK_EMBEDDING_MODEL_ID; do
  app_model=$(sed -n "s/^$key=//p" "$DEPLOY_DIR/app.env.ec2")
  [[ $app_model == "${!key}" ]] ||
    warn "$key in $DEPLOY_ENV differs from $key in app.env.ec2: the app's calls to that model would be refused"
done

check_identity

# The committed JSON uses the placeholders ACCT, BUCKET and BEDROCK_RESOURCES; the real values exist only
# in this temp file.
policy_file=$(mktemp)
trap 'rm -f "$policy_file"' EXIT
sed -e "s/\bACCT\b/$EXPECTED_ACCOUNT_ID/g" -e "s/\bBUCKET\b/$BUCKET/g" \
  -e "s|\"BEDROCK_RESOURCES\"|$bedrock_resources|" \
  "$DEPLOY_DIR/iam/instance-policy.json" >"$policy_file"
if grep -Eq '\b(ACCT|BUCKET|BEDROCK_RESOURCES)\b' "$policy_file"; then die "a placeholder is left in the instance policy"; fi

if exists NoSuchEntity aws iam get-role --role-name "$ROLE_NAME"; then
  info "role $ROLE_NAME exists: trust policy rewritten"
  run aws iam update-assume-role-policy --role-name "$ROLE_NAME" \
    --policy-document "file://$DEPLOY_DIR/iam/instance-trust.json"
else
  info "creating role $ROLE_NAME"
  run aws iam create-role --role-name "$ROLE_NAME" \
    --description "TheraBrief EC2 instance: app data, the app secrets, SSM" \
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
