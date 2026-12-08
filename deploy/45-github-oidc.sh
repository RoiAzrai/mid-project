#!/usr/bin/env bash
# Step 4b (free). GitHub Actions CD (M4.4): the OIDC identity provider for token.actions.githubusercontent.com
# and the role therabrief-github-deploy that .github/workflows/cd.yaml assumes. Trust: deploy/iam/github-trust.json
# (only this repository's main branch). Inline policy: deploy/iam/github-deploy-policy.json (SSM Run
# Command on the therabrief instance, nothing else: the instance builds the images itself, there is no
# registry). An account has one provider per URL: if one already exists (for example another project's),
# it is reused and left untagged.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

check_identity

# The committed JSON uses the placeholder ACCT; the real values exist only in these temp files.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for name in github-trust github-deploy-policy; do
  sed -e "s/\bACCT\b/$EXPECTED_ACCOUNT_ID/g" "$DEPLOY_DIR/iam/$name.json" >"$work/$name.json"
  if grep -Eq '\bACCT\b' "$work/$name.json"; then die "a placeholder is left in iam/$name.json"; fi
done

# No thumbprint: AWS checks GitHub's certificate against its own trusted CA list.
if exists NoSuchEntity aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN"; then
  clients=$(lookup aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN" \
    --query ClientIDList --output text)
  if [[ " $clients " == *[[:space:]]"$OIDC_AUDIENCE"[[:space:]]* ]]; then
    info "OIDC provider $OIDC_HOST exists, with the audience $OIDC_AUDIENCE"
  else
    info "OIDC provider $OIDC_HOST exists: adding the audience $OIDC_AUDIENCE"
    run aws iam add-client-id-to-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN" \
      --client-id "$OIDC_AUDIENCE"
  fi
else
  info "creating OIDC provider $OIDC_HOST"
  run aws iam create-open-id-connect-provider --url "https://$OIDC_HOST" --client-id-list "$OIDC_AUDIENCE" \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$OIDC_HOST" >/dev/null
fi

if exists NoSuchEntity aws iam get-role --role-name "$GITHUB_ROLE_NAME"; then
  info "role $GITHUB_ROLE_NAME exists: trust policy rewritten"
  run aws iam update-assume-role-policy --role-name "$GITHUB_ROLE_NAME" \
    --policy-document "file://$work/github-trust.json"
else
  info "creating role $GITHUB_ROLE_NAME"
  run aws iam create-role --role-name "$GITHUB_ROLE_NAME" \
    --description "TheraBrief CD: GitHub Actions on main pushes the images and deploys with SSM" \
    --assume-role-policy-document "file://$work/github-trust.json" --max-session-duration 3600 \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$GITHUB_ROLE_NAME" --query Role.RoleName --output text
fi

# Overwrites safely.
run aws iam put-role-policy --role-name "$GITHUB_ROLE_NAME" --policy-name "$GITHUB_POLICY_NAME" \
  --policy-document "file://$work/github-deploy-policy.json"

info "GitHub OIDC done. Next (README, MANUAL G2): set the repository secret AWS_DEPLOY_ROLE_ARN to the output of"
info "  aws iam get-role --role-name $GITHUB_ROLE_NAME --query Role.Arn --output text"
