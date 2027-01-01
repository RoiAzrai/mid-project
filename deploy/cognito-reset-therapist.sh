#!/usr/bin/env bash
# A therapist's forgotten password or lost phone (decision H). Usage: cognito-reset-therapist.sh <therapist id>
# The same steps as a patient's reset in records-service: the old password is switched off first (a random one that
# nobody gets), then the authenticator app is disconnected, then the new temporary password, then every device is
# signed out. If a step fails, run it again. The temporary password is typed at a hidden prompt and never shown.
# An ID token that is already in a browser works until it ends (up to 4 hours).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=cognito-lib.sh
source "$(dirname "$0")/cognito-lib.sh"

# set_password USERNAME PERMANENT, with the password on stdin.
set_password() {
  if is_dry; then
    cat >/dev/null  # read it anyway: a writer without a reader fails the pipeline
  else
    python3 -c '
import json, sys
json.dump({"UserPoolId": sys.argv[1], "Username": sys.argv[2], "Password": sys.stdin.read(),
           "Permanent": sys.argv[3] == "true"}, sys.stdout)' "$POOL_ID" "$1" "$2" >"$WORK/password.json"
  fi
  run aws cognito-idp admin-set-user-password --cli-input-json "file://$WORK/password.json"
}

main() {
  [[ $# -eq 1 ]] || die "usage: $0 <therapist id>"
  local id=$1 username=${1,,}
  check_therapist_id "$id"
  make_work_dir
  check_identity
  if is_dry; then
    find_pool
    [[ -n $POOL_ID ]] || POOL_ID=$DRY_POOL_ID
  fi
  if ! is_dry || [[ $POOL_ID != "$DRY_POOL_ID" ]]; then
    require_pool
    load_user "$username"
    [[ -n $USER_STATUS ]] || die "there is no login $username (cognito-create-therapist.sh makes one)"
    [[ $USER_THERAPIST_ID == "$id" && -z $USER_PATIENT_ID && $USER_GROUPS == therapist ]] ||
      die "the login $username is not a therapist with the id $id: nothing was changed"
  fi

  TEMP_PASSWORD=""
  is_dry || ask_temporary_password
  info "1/4 the old password is switched off"
  printf '%sAa1-' "$(head -c 32 /dev/urandom | base64 -w0 | tr -d '/+=')" | set_password "$username" true
  info "2/4 the authenticator app is disconnected"
  if is_dry; then
    run aws cognito-idp admin-delete-software-token --user-pool-id "$POOL_ID" --username "$username"
  elif ! exists ResourceNotFoundException aws cognito-idp admin-delete-software-token --user-pool-id "$POOL_ID" --username "$username"; then
    info "no app was connected"
  fi
  info "3/4 the new temporary password"
  printf '%s' "$TEMP_PASSWORD" | set_password "$username" false
  unset TEMP_PASSWORD
  info "4/4 every device is signed out"
  run aws cognito-idp admin-user-global-sign-out --user-pool-id "$POOL_ID" --username "$username"
  is_dry || info "done: at the next sign-in $username chooses a password and connects an app"
}
run_main "$@"
