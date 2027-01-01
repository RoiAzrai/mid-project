#!/usr/bin/env bash
# Cognito step 1 (free). The user pool, with the settings in deploy/cognito/*.json: MFA, one app client, two groups.
# MFA (authenticator app only) cannot be given when a pool is created, so it is set right after, read back, and the
# script stops unless it is ON. Only then are the app client (without it nobody can sign in) and the groups made.
# Safe to run again: it makes what is missing. A setting that differs is reported, never changed: fix it by hand.
# Throwaway pool: COGNITO_POOL_NAME=therabrief-users-test-<name> (README, "Cognito").
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=cognito-lib.sh
source "$(dirname "$0")/cognito-lib.sh"

main() {
  [[ $# -eq 0 ]] || die "usage: $0"
  make_work_dir
  check_identity
  find_pool
  local missing=0 has_users=0 mfa=OFF groups="" group
  CLIENT_ID=""
  if [[ -n $POOL_ID ]]; then
    info "the user pool $COGNITO_POOL_NAME exists"
    read_mfa
    mfa=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("MfaConfiguration", "missing"))' "$WORK/mfa.json")
    find_client
    groups=$(lookup aws cognito-idp list-groups --user-pool-id "$POOL_ID" --query 'Groups[].GroupName' --output json)
  else
    info "creating the user pool $COGNITO_POOL_NAME with these settings (the two ids can never be changed later):"
    cat "$DEPLOY_DIR/cognito/user-pool.json"
    POOL_ID=$(run aws cognito-idp create-user-pool --pool-name "$COGNITO_POOL_NAME" \
      --user-pool-tags "Project=$PROJECT,Name=$COGNITO_POOL_NAME" \
      --cli-input-json "file://$DEPLOY_DIR/cognito/user-pool.json" --query UserPool.Id --output text)
    missing=1
    if is_dry; then POOL_ID=$DRY_POOL_ID; fi
  fi

  if [[ $mfa != ON ]]; then
    missing=1
    if [[ $POOL_ID != "$DRY_POOL_ID" ]]; then
      has_users=$(lookup aws cognito-idp list-users --user-pool-id "$POOL_ID" --limit 1 --no-paginate --query 'length(Users)' --output text)
    fi
    [[ $has_users == 0 ]] || die "MFA is $mfa and the pool already has users: look into it first"
    run aws cognito-idp set-user-pool-mfa-config --user-pool-id "$POOL_ID" \
      --software-token-mfa-configuration Enabled=true --mfa-configuration ON --query MfaConfiguration --output text >/dev/null
    if is_dry; then
      info "a real run reads MFA back here and stops unless it is ON, authenticator app only"
    else
      require_mfa_on
      info "MFA is ON, authenticator app only"
    fi
  fi

  if [[ -z $CLIENT_ID ]]; then
    missing=1
    info "creating the app client $COGNITO_CLIENT_NAME:"
    cat "$DEPLOY_DIR/cognito/app-client.json"
    run aws cognito-idp create-user-pool-client --user-pool-id "$POOL_ID" --client-name "$COGNITO_CLIENT_NAME" \
      --cli-input-json "file://$DEPLOY_DIR/cognito/app-client.json" --query UserPoolClient.ClientId --output text >/dev/null
  fi
  for group in therapist patient; do
    [[ $groups != *"\"$group\""* ]] || continue
    missing=1
    run aws cognito-idp create-group --user-pool-id "$POOL_ID" --group-name "$group" --query Group.GroupName --output text >/dev/null
  done

  if is_dry && [[ $missing == 1 ]]; then
    info "dry run done: a real run then compares every setting with deploy/cognito/*.json"
    return
  fi
  require_pool_as_planned
  info "for app.env.ec2 at the activation (PR 7), not before:"
  echo "AUTH_ISSUER=https://cognito-idp.$AWS_REGION.amazonaws.com/$POOL_ID"
  echo "AUTH_AUDIENCE=$CLIENT_ID"
}
run_main "$@"
