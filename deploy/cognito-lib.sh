# shellcheck shell=bash disable=SC2034
# Shared by the Cognito scripts (docs/cognito-plan.md, PR 6). Sourced after lib.sh, never run.
#
# Only our own pool is ever named, read or changed: the real one, or a throwaway one for a test
# (COGNITO_POOL_NAME=therabrief-users-test-<letters and digits>). A pool is found by that exact name and must also be
# tagged Project=therabrief. No other pool in the account is described or changed.

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  echo "cognito-lib.sh is sourced by the other scripts, not run" >&2
  exit 1
fi
set +x  # even under "bash -x", nothing below is traced: these scripts handle passwords and a key
umask 077

readonly REAL_POOL_NAME="therabrief-users"
COGNITO_POOL_NAME="${COGNITO_POOL_NAME:-$REAL_POOL_NAME}"
[[ $COGNITO_POOL_NAME =~ ^therabrief-users(-test-[a-z0-9]{1,20})?$ ]] ||
  die "COGNITO_POOL_NAME must be $REAL_POOL_NAME, or $REAL_POOL_NAME-test-<letters and digits> for a throwaway pool"
# A throwaway pool gets an IAM user of its own, so a test never changes the real user's policy or key.
readonly COGNITO_IAM_USER="therabrief-records-cognito${COGNITO_POOL_NAME#"$REAL_POOL_NAME"}"
readonly COGNITO_POLICY_NAME="therabrief-records-cognito"
readonly COGNITO_CLIENT_NAME="therabrief-web"
readonly DRY_POOL_ID="${AWS_REGION}_DRYRUN"
readonly SESSION_DOCUMENT="SSM-SessionManagerRunShell"

# run_main ARGS...: runs the script's main and hides the account id in all it prints, AWS's error messages included.
run_main() { main "$@" 2>&1 | sed -u "s/$EXPECTED_ACCOUNT_ID/<account id>/g"; }

# A private folder for request and answer files, removed when main ends.
make_work_dir() {
  WORK=$(mktemp -d)
  trap 'find "$WORK" -type f -exec shred -u {} + 2>/dev/null; rm -rf "$WORK"' EXIT
}

# --- The pool --------------------------------------------------------------------------------------
# Sets POOL_ID: empty when there is no pool of this name. Stops if the one found is not tagged as ours.
find_pool() {
  local owner
  POOL_ID=$(lookup aws cognito-idp list-user-pools --max-results 60 \
    --query "UserPools[?Name=='$COGNITO_POOL_NAME'].Id" --output text | xargs)
  [[ -n $POOL_ID ]] || return 0
  [[ $POOL_ID != *" "* ]] || die "there is more than one user pool named $COGNITO_POOL_NAME: nothing was changed"
  owner=$(lookup aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" \
    --query 'UserPool.[Name,UserPoolTags.Project]' --output text | xargs)
  [[ $owner == "$COGNITO_POOL_NAME $PROJECT" ]] ||
    die "the user pool $COGNITO_POOL_NAME is not tagged Project=$PROJECT: it may not be ours, so it is not touched"
}

read_mfa() {
  aws cognito-idp get-user-pool-mfa-config --user-pool-id "$POOL_ID" --output json >"$WORK/mfa.json" ||
    die "cannot read the MFA setting"
}

# Fails unless MFA is ON with the authenticator app only.
require_mfa_on() {
  read_mfa
  python3 "$DEPLOY_DIR/cognito/settings_check.py" mfa "$WORK" || die "the pool's MFA is not as required: no user may be created"
}

# Sets CLIENT_ID: empty when there is no app client. A second one could allow another way in, so it is refused.
find_client() {
  CLIENT_ID=$(lookup aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" \
    --query 'UserPoolClients[].ClientId' --output text | xargs)
  [[ $CLIENT_ID != *" "* ]] || die "the pool has more than one app client"
}

# Every setting of the real pool against deploy/cognito/*.json. Reads only. Needs POOL_ID.
require_pool_as_planned() {
  find_client
  [[ -n $CLIENT_ID ]] || die "the pool has no app client: run 60-cognito-pool.sh first"
  read_mfa
  aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --output json >"$WORK/pool.json" || die "cannot read the pool"
  aws cognito-idp describe-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" --output json \
    >"$WORK/client.json" || die "cannot read the app client"
  aws cognito-idp list-groups --user-pool-id "$POOL_ID" --output json >"$WORK/groups.json" || die "cannot read the groups"
  python3 "$DEPLOY_DIR/cognito/settings_check.py" all "$WORK" || die "the user pool is not as planned (the lines above)"
  info "the user pool is as required: MFA is ON, authenticator app only"
}

# For the scripts that need a finished pool.
require_pool() {
  find_pool
  [[ -n $POOL_ID ]] || die "there is no user pool $COGNITO_POOL_NAME: run 60-cognito-pool.sh first"
  require_pool_as_planned
}

# --- Users -----------------------------------------------------------------------------------------
# Sets USER_STATUS (empty: no such user), USER_THERAPIST_ID, USER_PATIENT_ID and USER_GROUPS.
load_user() {
  local username=$1 found
  USER_STATUS="" USER_THERAPIST_ID="" USER_PATIENT_ID="" USER_GROUPS=""
  exists UserNotFoundException aws cognito-idp admin-get-user --user-pool-id "$POOL_ID" --username "$username" \
    --query UserStatus --output text || return 0
  found=$(lookup aws cognito-idp admin-get-user --user-pool-id "$POOL_ID" --username "$username" --output text \
    --query "[UserStatus,UserAttributes[?Name=='custom:therapist_id'].Value|[0],UserAttributes[?Name=='custom:patient_id'].Value|[0]]")
  read -r USER_STATUS USER_THERAPIST_ID USER_PATIENT_ID <<<"$found"
  [[ $USER_PATIENT_ID != None ]] || USER_PATIENT_ID=""
  USER_GROUPS=$(lookup aws cognito-idp admin-list-groups-for-user --user-pool-id "$POOL_ID" --username "$username" \
    --query 'Groups[].GroupName' --output text | xargs)
}

check_therapist_id() { [[ $1 =~ ^[A-Za-z0-9_-]{1,64}$ ]] || die "the therapist id must be 1 to 64 letters, digits, - or _"; }

# Sets TEMP_PASSWORD from two hidden prompts. What was typed is never repeated.
ask_temporary_password() {
  local again LC_ALL=C
  # Whole lines, because run_main passes on whole lines only.
  echo "Type a temporary password for this therapist, then Enter (hidden):" >&2
  read -rs TEMP_PASSWORD || true
  echo "Type it again (hidden):" >&2
  read -rs again || true
  [[ $TEMP_PASSWORD == "$again" ]] || die "the two passwords are not the same: nothing was changed"
  [[ $TEMP_PASSWORD =~ ^[!-~]{8,256}$ && $TEMP_PASSWORD =~ [A-Z] && $TEMP_PASSWORD =~ [a-z] &&
    $TEMP_PASSWORD =~ [0-9] && $TEMP_PASSWORD =~ [^A-Za-z0-9] ]] ||
    die "the password must have 8 characters or more, without spaces: a capital and a small letter, a digit and a symbol"
}

# --- The IAM user, the shared role and the server ---------------------------------------------------
# The policy for this pool and the server's fixed address, in $WORK/policy.json. Needs POOL_ID and EIP_IP.
render_policy() {
  sed -e "s/\bACCT\b/$EXPECTED_ACCOUNT_ID/g" -e "s/\bPOOL_ID\b/$POOL_ID/g" -e "s/\bSERVER_IP\b/$EIP_IP/g" \
    "$DEPLOY_DIR/iam/records-cognito-policy.json" >"$WORK/policy.json"
  if grep -Eq '\b(ACCT|POOL_ID|SERVER_IP)\b' "$WORK/policy.json"; then die "a placeholder is left in the policy"; fi
}

require_server_ip() {
  load_eip
  [[ -n $EIP_IP ]] || die "there is no Elastic IP $EIP_NAME: the key must work from the server's address only"
  check_ipv4 "$EIP_IP"
}

# The existing user may have nothing but our one inline policy.
require_user_is_bare() {
  local owner found
  owner=$(lookup aws iam get-user --user-name "$COGNITO_IAM_USER" --query "User.Tags[?Key=='Project'].Value|[0]" --output text)
  [[ $owner == "$PROJECT" ]] || die "the IAM user $COGNITO_IAM_USER is not tagged Project=$PROJECT: not touched"
  found=$(lookup aws iam list-user-policies --user-name "$COGNITO_IAM_USER" --query PolicyNames --output text | xargs)
  [[ -z $found || $found == "$COGNITO_POLICY_NAME" ]] || die "$COGNITO_IAM_USER has other inline policies"
  found=$(lookup aws iam list-attached-user-policies --user-name "$COGNITO_IAM_USER" --query 'AttachedPolicies[].PolicyName' --output text)
  [[ -z $found ]] || die "$COGNITO_IAM_USER has attached policies"
  found=$(lookup aws iam list-groups-for-user --user-name "$COGNITO_IAM_USER" --query 'Groups[].GroupName' --output text)
  [[ -z $found ]] || die "$COGNITO_IAM_USER is in groups"
  if exists NoSuchEntity aws iam get-login-profile --user-name "$COGNITO_IAM_USER"; then
    die "$COGNITO_IAM_USER has a console password"
  fi
}

# role_may_not RESOURCE ACTION...: asks IAM's own simulator (a read) about the shared instance role.
role_may_not() {
  local resource=$1 action answer
  shift
  answer=$(lookup aws iam simulate-principal-policy \
    --policy-source-arn "arn:aws:iam::$EXPECTED_ACCOUNT_ID:role/$ROLE_NAME" --resource-arns "$resource" --action-names "$@" \
    --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text)
  for action in "$@"; do
    # An action that is missing from the answer is a failure too.
    grep -Eq "^${action}[[:space:]]+(implicit|explicit)Deny$" <<<"$answer" || die "the shared role $ROLE_NAME may $action"
  done
}

# A policy that someone else attached to the shared role (the course account attaches one that blocks costly models) is
# fine when it only denies: it cannot give the role anything.
require_policy_only_denies() {
  local arn=$1 version
  version=$(lookup aws iam get-policy --policy-arn "$arn" --query Policy.DefaultVersionId --output text)
  aws iam get-policy-version --policy-arn "$arn" --version-id "$version" --query PolicyVersion.Document --output json \
    >"$WORK/attached.json" || die "cannot read the policy ${arn##*/} of the shared role"
  python3 -c '
import json, sys
statements = json.load(open(sys.argv[1]))["Statement"]
statements = statements if isinstance(statements, list) else [statements]
sys.exit(0 if all(item["Effect"] == "Deny" for item in statements) else 1)' "$WORK/attached.json" ||
    die "the shared role $ROLE_NAME has another attached policy that allows something: ${arn##*/}"
  info "the shared role also has the policy ${arn##*/}: it only denies"
}

# Every container can use the shared role. It must not be able to make or change keys, run a command on the server as
# root (the only way to the key file), or change logins itself. The simulator is asked about exact resources, so the
# role's list of policies is checked too: the committed ones only (their content has its own test).
require_role_cannot_reach_the_key() {
  local found arn instance user_arn
  found=$(lookup aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output text | xargs)
  [[ $found == "$ROLE_POLICY_NAME" ]] || die "the shared role $ROLE_NAME has other inline policies than $ROLE_POLICY_NAME"
  found=$(lookup aws iam list-attached-role-policies --role-name "$ROLE_NAME" --query 'AttachedPolicies[].PolicyArn' --output text | xargs)
  [[ " $found " == *" $SSM_CORE_POLICY_ARN "* ]] || die "the shared role $ROLE_NAME does not have the SSM core policy"
  for arn in $found; do
    [[ $arn == "$SSM_CORE_POLICY_ARN" ]] || require_policy_only_denies "$arn"
  done
  user_arn="arn:aws:iam::$EXPECTED_ACCOUNT_ID:user/$COGNITO_IAM_USER"
  role_may_not "$user_arn" iam:CreateAccessKey iam:UpdateAccessKey iam:CreateUser iam:CreateLoginProfile iam:PutUserPolicy \
    iam:AttachUserPolicy iam:AddUserToGroup
  role_may_not "arn:aws:iam::$EXPECTED_ACCOUNT_ID:role/$ROLE_NAME" iam:PutRolePolicy iam:AttachRolePolicy iam:UpdateAssumeRolePolicy
  instance=$(instance_ids running | xargs)
  role_may_not "arn:aws:ec2:$AWS_REGION:$EXPECTED_ACCOUNT_ID:instance/${instance:-*}" ssm:SendCommand ssm:StartSession
  role_may_not "arn:aws:cognito-idp:$AWS_REGION:$EXPECTED_ACCOUNT_ID:userpool/${POOL_ID:-*}" cognito-idp:AdminCreateUser \
    cognito-idp:AdminAddUserToGroup cognito-idp:AdminGetUser cognito-idp:AdminSetUserPassword \
    cognito-idp:AdminDeleteSoftwareToken cognito-idp:AdminUserGlobalSignOut
  info "the shared role $ROLE_NAME can make no key, run no command on the server and change no login"
}

# The key is pasted in a Session Manager session: its text may not be kept in S3 or CloudWatch.
require_session_logging_off() {
  if ! exists InvalidDocument aws ssm get-document --name "$SESSION_DOCUMENT" --query Name --output text; then
    info "session logging is off (no Session Manager preferences)"
    return
  fi
  aws ssm get-document --name "$SESSION_DOCUMENT" --query Content --output text >"$WORK/session.json" ||
    die "cannot read the Session Manager preferences"
  python3 -c '
import json, sys
inputs = json.load(open(sys.argv[1])).get("inputs", {})
sys.exit(1 if inputs.get("s3BucketName") or inputs.get("cloudWatchLogGroupName") else 0)' "$WORK/session.json" ||
    die "session logging is on (Systems Manager, Session Manager, Preferences): turn it off first"
  info "session logging is off"
}
