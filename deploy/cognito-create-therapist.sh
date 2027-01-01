#!/usr/bin/env bash
# A therapist's Cognito login. Usage: cognito-create-therapist.sh <therapist id> <display name>
# The id must be the therapist's id of today (therapist-demo), so no data moves: it can never be changed later.
# The username is the id in small letters. The temporary password is typed at a hidden prompt, never shown, and ends
# after 7 days; at the first sign-in the therapist chooses a password and connects an authenticator app.
# A run that stopped half way can be run again. An existing login is never changed: cognito-reset-therapist.sh.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=cognito-lib.sh
source "$(dirname "$0")/cognito-lib.sh"

main() {
  [[ $# -eq 2 ]] || die "usage: $0 <therapist id> <display name>"
  local id=$1 name=$2 username=${1,,}
  check_therapist_id "$id"
  [[ $name =~ [^[:space:]] && ${#name} -le 200 ]] || die "the display name must not be empty (200 characters at most)"
  make_work_dir
  check_identity
  if is_dry; then
    find_pool
    [[ -n $POOL_ID ]] || POOL_ID=$DRY_POOL_ID
  fi
  if ! is_dry || [[ $POOL_ID != "$DRY_POOL_ID" ]]; then
    require_pool
    load_user "$username"
    if [[ -n $USER_STATUS ]]; then
      [[ $USER_THERAPIST_ID == "$id" && -z $USER_PATIENT_ID ]] || die "the username $username belongs to another login: nothing was changed"
      [[ -z $USER_GROUPS ]] || die "this therapist already has a login: nothing was changed (cognito-reset-therapist.sh resets it)"
      info "the login was made by a run that stopped: adding the group, its temporary password stays"
      add_to_group "$username"
      return
    fi
  fi

  info "a login $username: custom:therapist_id=$id, the name (${#name} characters), group therapist, no message sent"
  if ! is_dry; then
    ask_temporary_password
    # The password goes in on stdin, never as an argument.
    printf '%s' "$TEMP_PASSWORD" | python3 -c '
import json, sys
pool, username, therapist_id, name = sys.argv[1:]
attributes = {"name": name.strip(), "custom:therapist_id": therapist_id}
json.dump({"UserPoolId": pool, "Username": username, "TemporaryPassword": sys.stdin.read(), "MessageAction": "SUPPRESS",
           "UserAttributes": [{"Name": k, "Value": v} for k, v in attributes.items()]}, sys.stdout)' \
      "$POOL_ID" "$username" "$id" "$name" >"$WORK/user.json"
    unset TEMP_PASSWORD
  fi
  run aws cognito-idp admin-create-user --cli-input-json "file://$WORK/user.json" --query User.UserStatus --output text >/dev/null
  add_to_group "$username"
}

add_to_group() {
  run aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL_ID" --username "$1" --group-name therapist
  is_dry || info "done: $1 can sign in once the site uses Cognito"
}
run_main "$@"
