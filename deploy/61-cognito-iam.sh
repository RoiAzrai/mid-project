#!/usr/bin/env bash
# Cognito step 2 (free). The IAM user therabrief-records-cognito: one inline policy (six Cognito actions, this pool,
# from the server's fixed address only) and one access key, for records-service alone.
# The key is never printed. It is written once to KEY_FILE (default ~/therabrief-cognito-key.txt, mode 600, outside the
# repository): paste its two lines into deploy/cognito-server-key.sh on the server, then: shred -u <file>.
# Lost or leaked key: REPLACE_KEY=1 deletes it and makes a new one. Until the new one is on the server and the
# release is deployed again, patient logins cannot be created or reset (signing in still works).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=cognito-lib.sh
source "$(dirname "$0")/cognito-lib.sh"
KEY_FILE="${KEY_FILE:-$HOME/therabrief-cognito-key.txt}"

main() {
  [[ $# -eq 0 ]] || die "usage: $0"
  [[ ${REPLACE_KEY:-0} == [01] ]] || die "REPLACE_KEY must be 0 or 1"
  local key_path keys="" new_user=0 new_key=1
  key_path=$(realpath -m "$KEY_FILE")
  [[ $key_path/ != "$REPO_ROOT"/* ]] || die "KEY_FILE is inside the repository: choose a place outside it"
  make_work_dir
  check_identity
  find_pool
  if [[ -n $POOL_ID ]]; then
    require_pool_as_planned
    require_server_ip
  else
    is_dry || die "there is no user pool $COGNITO_POOL_NAME: run 60-cognito-pool.sh first"
    POOL_ID=$DRY_POOL_ID EIP_IP=192.0.2.1  # placeholders for the dry run
  fi
  require_session_logging_off
  render_policy

  if exists NoSuchEntity aws iam get-user --user-name "$COGNITO_IAM_USER"; then
    info "the IAM user $COGNITO_IAM_USER exists"
    require_user_is_bare
    keys=$(lookup aws iam list-access-keys --user-name "$COGNITO_IAM_USER" --query 'AccessKeyMetadata[].AccessKeyId' --output text)
  else
    new_user=1
  fi
  if [[ -n $keys && ${REPLACE_KEY:-0} == 0 ]]; then new_key=0; fi
  # Checked before the first change.
  if [[ $new_key == 1 && -e $KEY_FILE ]]; then die "$KEY_FILE exists: shred it (shred -u) or set KEY_FILE"; fi

  if exists NoSuchEntity aws iam get-role --role-name "$ROLE_NAME"; then
    require_role_cannot_reach_the_key
  else
    is_dry || die "there is no role $ROLE_NAME: run 40-iam.sh first"
  fi

  if [[ $new_user == 1 ]]; then
    run aws iam create-user --user-name "$COGNITO_IAM_USER" \
      --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$COGNITO_IAM_USER" --query User.UserName --output text >/dev/null
  fi
  info "its one policy (POOL_ID is this pool, SERVER_IP the server's Elastic IP):"
  cat "$DEPLOY_DIR/iam/records-cognito-policy.json"
  run aws iam put-user-policy --user-name "$COGNITO_IAM_USER" --policy-name "$COGNITO_POLICY_NAME" \
    --policy-document "file://$WORK/policy.json"

  if [[ $new_key == 0 ]]; then
    info "it has an access key already: none is made (REPLACE_KEY=1 replaces it)"
    return
  fi
  if is_dry; then
    [[ -z $keys ]] || echo "[dry-run] delete the old access key"
    echo "[dry-run] make one access key, never shown, in $KEY_FILE (mode 600)"
    return
  fi
  make_key "$keys"
  info "the access key is in $KEY_FILE (mode 600). Paste it on the server (README, \"Cognito\"), then: shred -u $KEY_FILE"
}

# The file is made before the key, so a key is never made without a place to keep it.
make_key() {
  local old
  (set -o noclobber && : >"$KEY_FILE") || die "cannot write $KEY_FILE"
  for old in $1; do
    aws iam delete-access-key --user-name "$COGNITO_IAM_USER" --access-key-id "$old" || die "cannot delete the old key"
  done
  aws iam create-access-key --user-name "$COGNITO_IAM_USER" --query 'AccessKey.[AccessKeyId,SecretAccessKey]' \
    --output text | tr '\t' '\n' >"$KEY_FILE" || { rm -f "$KEY_FILE"; die "cannot make the access key"; }
}
run_main "$@"
