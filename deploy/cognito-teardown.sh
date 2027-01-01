#!/usr/bin/env bash
# Deletes the Cognito setup: the access key, the policy and the IAM user, then the user pool with every login in it.
# There is no way back. With no argument it is a DRY RUN. It deletes only with both:
# DRY_RUN=0 cognito-teardown.sh --yes <pool name>
# It refuses the real pool while app.env.ec2 has AUTH_MODE=cognito. Throwaway pool: COGNITO_POOL_NAME (README).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=cognito-lib.sh
source "$(dirname "$0")/cognito-lib.sh"
if [[ $# -eq 0 ]]; then
  DRY_RUN=1
elif [[ $# -ne 2 || $1 != --yes || $2 != "$COGNITO_POOL_NAME" ]]; then
  die "usage: $0 [--yes $COGNITO_POOL_NAME]"
fi

delete_user() {
  local keys key
  if ! exists NoSuchEntity aws iam get-user --user-name "$COGNITO_IAM_USER"; then
    info "no IAM user $COGNITO_IAM_USER"
    return
  fi
  require_user_is_bare
  keys=$(lookup aws iam list-access-keys --user-name "$COGNITO_IAM_USER" --query 'AccessKeyMetadata[].AccessKeyId' --output text)
  for key in $keys; do
    # Not through run: it would print the key id.
    if is_dry; then echo "[dry-run] delete an access key of $COGNITO_IAM_USER"; continue; fi
    aws iam delete-access-key --user-name "$COGNITO_IAM_USER" --access-key-id "$key" || die "cannot delete the access key"
  done
  if [[ -n $(lookup aws iam list-user-policies --user-name "$COGNITO_IAM_USER" --query PolicyNames --output text) ]]; then
    run aws iam delete-user-policy --user-name "$COGNITO_IAM_USER" --policy-name "$COGNITO_POLICY_NAME"
  fi
  run aws iam delete-user --user-name "$COGNITO_IAM_USER"
}

delete_pool() {
  if [[ -z $POOL_ID ]]; then
    info "no user pool $COGNITO_POOL_NAME"
    return
  fi
  # update-user-pool puts every setting it is not given back to its default, MFA too. So all of them are sent:
  # if the delete then fails, the pool that stays is still a safe one.
  python3 -c '
import json, sys
settings = json.load(open(sys.argv[1]))
del settings["Schema"], settings["UsernameConfiguration"]  # fixed when the pool was created
settings.update(UserPoolId=sys.argv[2], DeletionProtection="INACTIVE", MfaConfiguration="ON",
                UserPoolTags={"Project": sys.argv[3], "Name": sys.argv[4]})
json.dump(settings, sys.stdout)' "$DEPLOY_DIR/cognito/user-pool.json" "$POOL_ID" "$PROJECT" "$COGNITO_POOL_NAME" >"$WORK/update.json"
  run aws cognito-idp update-user-pool --cli-input-json "file://$WORK/update.json"
  run aws cognito-idp delete-user-pool --user-pool-id "$POOL_ID" ||
    die "the pool was not deleted, and its deletion protection is off: run this script again"
}

main() {
  make_work_dir
  check_identity
  if ! is_dry && [[ $COGNITO_POOL_NAME == "$REAL_POOL_NAME" && $(site_setting AUTH_MODE) == cognito ]]; then
    die "the site uses this pool (AUTH_MODE=cognito in app.env.ec2): go back to the dev login first"
  fi
  find_pool
  delete_user
  delete_pool
  if is_dry; then
    info "DRY RUN finished: nothing was deleted. For real: DRY_RUN=0 $0 --yes $COGNITO_POOL_NAME"
  else
    info "done. On the server, if the key file is there: sudo shred -u /etc/therabrief/records-cognito.env"
  fi
}
run_main "$@"
