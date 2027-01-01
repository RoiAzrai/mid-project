#!/usr/bin/env bash
# The check of the whole Cognito setup. It only reads, so DRY_RUN makes no difference. Run it from your computer right
# before the activation (PR 7), and after any change. It fails unless: MFA is ON (authenticator app only) and every
# pool setting is as in deploy/cognito/*.json; the IAM user has one key and only its one policy, for this pool and the
# server's address; the shared role can reach neither the key nor the logins; session logging is off.
# The server cannot run it: its role and its key may not read the pool's settings. What the server checks by itself on
# every deploy is in instance-deploy.sh.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=cognito-lib.sh
source "$(dirname "$0")/cognito-lib.sh"

main() {
  [[ $# -eq 0 ]] || die "usage: $0"
  make_work_dir
  check_identity
  require_pool
  if [[ $(site_setting AUTH_MODE) == cognito && $COGNITO_POOL_NAME == "$REAL_POOL_NAME" ]]; then
    [[ $(site_setting AUTH_ISSUER) == "https://cognito-idp.$AWS_REGION.amazonaws.com/$POOL_ID" ]] ||
      die "AUTH_ISSUER in app.env.ec2 is not this pool"
    [[ $(site_setting AUTH_AUDIENCE) == "$CLIENT_ID" ]] || die "AUTH_AUDIENCE in app.env.ec2 is not this pool's app client"
  fi

  exists NoSuchEntity aws iam get-user --user-name "$COGNITO_IAM_USER" ||
    die "there is no IAM user $COGNITO_IAM_USER: run 61-cognito-iam.sh first"
  require_user_is_bare
  local keys
  keys=$(lookup aws iam list-access-keys --user-name "$COGNITO_IAM_USER" --query 'AccessKeyMetadata[].Status' --output text | xargs)
  [[ $keys == Active ]] || die "$COGNITO_IAM_USER must have exactly one active access key"
  require_server_ip
  render_policy
  aws iam get-user-policy --user-name "$COGNITO_IAM_USER" --policy-name "$COGNITO_POLICY_NAME" \
    --query PolicyDocument --output json >"$WORK/live-policy.json" || die "cannot read the policy of $COGNITO_IAM_USER"
  python3 -c 'import json, sys; a, b = (json.load(open(f)) for f in sys.argv[1:]); sys.exit(a != b)' \
    "$WORK/policy.json" "$WORK/live-policy.json" || die "the live policy of $COGNITO_IAM_USER is not the one for this pool and the server's address"
  info "$COGNITO_IAM_USER has one active key and one policy: six actions, this pool, the server's address"

  require_role_cannot_reach_the_key
  require_session_logging_off
  info "Cognito setup ok"
}
run_main "$@"
