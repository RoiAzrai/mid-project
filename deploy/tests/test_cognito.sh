#!/usr/bin/env bash
# Tests for the Cognito scripts (docs/cognito-plan.md, PR 6). No AWS call is possible: a fake `aws`
# (fake_cognito_aws.py) comes first on PATH and keeps a made-up account in a file; AWS credentials and config are
# pointed at nothing. Run from anywhere: bash deploy/tests/test_cognito.sh
# The parts need nothing from each other, so they run at the same time, each in a folder of its own. One part alone:
# bash deploy/tests/test_cognito.sh <guards|pool|drift|iam|iam_drift|therapists|teardown|server>
# shellcheck disable=SC2016,SC2329 # code for the inner bash and python in single quotes; helpers called through check
set -uo pipefail

if [[ $# -eq 0 ]]; then
  parts=(guards pool drift iam iam_drift therapists teardown server)
  outputs=$(mktemp -d)
  trap 'rm -rf "$outputs"' EXIT
  declare -A pids=()
  for part in "${parts[@]}"; do
    bash "$0" "$part" >"$outputs/$part" 2>&1 &
    pids[$part]=$!
  done
  failed=""
  for part in "${parts[@]}"; do
    wait "${pids[$part]}" || failed+=" $part"
    cat "$outputs/$part"
  done
  [[ -z $failed ]] || { echo "Cognito tests failed in:$failed"; exit 1; }
  echo "all Cognito tests passed"
  exit 0
fi
PART=$1

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# The scripts run from a copy whose app.env.ec2 has the dev login, so the site's real pool is not in these tests.
# The cases with AUTH_MODE=cognito set their own.
REPO="$TMP/dev" DEPLOY="$TMP/dev/deploy"
mkdir -p "$REPO"
cp -r "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" "$DEPLOY"
sed -i -e 's/^AUTH_MODE=.*/AUTH_MODE=dev/' -e 's/^AUTH_ISSUER=.*/AUTH_ISSUER=therabrief-dev/' \
  -e 's/^AUTH_AUDIENCE=.*/AUTH_AUDIENCE=therabrief-dev/' "$TMP/dev/deploy/app.env.ec2"
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; failures=$((failures + 1)); }
check() { local name=$1; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

ACCT=$(printf '%012d' 0)
OTHER_ACCT=$(printf '%012d' 1)
mkdir -p "$TMP/bin" "$TMP/home" "$TMP/work"
install -m 755 "$DEPLOY/tests/fake_cognito_aws.py" "$TMP/bin/aws"
cat >"$TMP/deploy.env" <<ENV
EXPECTED_ACCOUNT_ID=$ACCT
EXPECTED_USER_ARN_SUFFIX=:user/roi
AWS_REGION=us-east-1
DEPLOY_WAIT_SECONDS=180
DEPLOY_CHECK_TIMEOUT_SECONDS=10
SSM_DEPLOY_TIMEOUT_SECONDS=1200
ENV
export PATH="$TMP/bin:$PATH" HOME="$TMP/home" TMPDIR="$TMP/work" DEPLOY_ENV="$TMP/deploy.env"
export FAKE_DIR="$TMP" FAKE_LOG="$TMP/log" FAKE_STATE="$TMP/state.json" FAKE_ACCOUNT="$ACCT"
export AWS_CONFIG_FILE="$TMP/none" AWS_SHARED_CREDENTIALS_FILE="$TMP/none" AWS_EC2_METADATA_DISABLED=true
unset AWS_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN DRY_RUN COGNITO_POOL_NAME REPLACE_KEY KEY_FILE
# Dummies, built at runtime so the repository holds nothing that looks like a key.
FAKE_KEY_ID="AKIA$(printf 'X%.0s' {1..16})" FAKE_KEY_SECRET=$(printf 'k%.0s' {1..40})
export FAKE_KEY_ID FAKE_KEY_SECRET
PASSWORD='Fake-Passw0rd!' SERVER_IP=198.51.100.7
KEY_OUT="$TMP/home/therabrief-cognito-key.txt"

fresh() {
  python3 - "$TMP/state.json" "$SERVER_IP" <<'PY'
import json, sys
foreign = {"describe": {"Id": "us-east-1_FOREIGN00", "Name": "other-project-users", "DeletionProtection": "INACTIVE"},
        "mfa": {"MfaConfiguration": "OFF"}, "clients": {}, "groups": [], "users": {}}
json.dump({"pools": {"us-east-1_FOREIGN00": foreign}, "iam_user": None, "eip": sys.argv[2], "session_document": None,
           "policies": {"guardrail": ["Deny", "Deny"], "one-deny": ["Deny"], "mixed": ["Deny", "Allow"]},
           "role": {"inline": ["therabrief-ec2-app"], "allowed": [],
                    "attached": ["arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"]}}, open(sys.argv[1], "w"))
PY
  rm -f "$KEY_OUT" "$TMP"/sent-*
}
# state CODE: changes the made-up account; `s` is all of it, `p` our pool, `c` its client, `d` its description.
state() {
  python3 - "$TMP/state.json" "$1" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
p = next((p for p in s["pools"].values() if p["describe"]["Name"].startswith("therabrief-")), None)
c = next(iter(p["clients"].values()), None) if p else None
d = p["describe"] if p else None
exec(sys.argv[2])
json.dump(s, open(sys.argv[1], "w"))
PY
}
# holds EXPR: true when the expression over the made-up account is.
holds() { state "sys.exit(0 if ($1) else 1)"; }
# cog SCRIPT DRY_RUN [ARGS...]: output in $TMP/out, aws calls in $TMP/log, exit code in $rc. Input: $INPUT.
ALL_OUT="$TMP/all-out"
: >"$ALL_OUT"
cog() {
  local script=$1 dry=$2
  shift 2
  local -a dry_env=("DRY_RUN=$dry")
  [[ $dry == unset ]] && dry_env=()
  : >"$TMP/log"
  rc=0
  env "${dry_env[@]}" bash "$DEPLOY/$script" "$@" >"$TMP/out" 2>&1 < <(printf '%s' "${INPUT:-}") || rc=$?
  cat "$TMP/out" >>"$ALL_OUT"
}
out_has() { grep -Fq -- "$1" "$TMP/out"; }
MUTATING='^[a-z0-9-]+ (admin-(create|add|set|delete|user-global)|create|put|delete|attach|set|update|tag)-'
no_change() { ! grep -Eq "$MUTATING" "$TMP/log"; }
refused() { [ "$rc" -ne 0 ] && grep -Fq -- "$1" "$TMP/out" && no_change; }
ok() { [ "$rc" -eq 0 ]; }
order() { [ "$(grep -Eo "$1" "$TMP/log" | paste -sd' ' -)" = "$2" ]; }
type_password() { INPUT="$1"$'\n'"${2-$1}"$'\n'; }
# An account with the finished pool, and one with the IAM user too: made by the scripts once, then copied.
made_pool() {
  if [[ -f $TMP/pool.saved ]]; then fresh; cp "$TMP/pool.saved" "$TMP/state.json"; return; fi
  fresh; cog 60-cognito-pool.sh 0; cp "$TMP/state.json" "$TMP/pool.saved"
}
made_all() {
  if [[ -f $TMP/all.saved ]]; then fresh; cp "$TMP/all.saved" "$TMP/state.json"; return; fi
  made_pool; cog 61-cognito-iam.sh 0; cp "$TMP/state.json" "$TMP/all.saved"
}

part_guards() {
# Every "<something>-users" in the scripts and their JSON is ours, apart from the AWS command list-users.
named_pools() { grep -rhoE '[A-Za-z0-9_-]+-users' "$DEPLOY" --include='*.sh' --include='*.json' --exclude-dir=tests | grep -vx 'list-users' | sort -u; }
check "named: the scripts name no user pool but ours" [ "$(named_pools)" = therabrief-users ]
if command -v shellcheck >/dev/null; then
  check "shellcheck" shellcheck -x -P SCRIPTDIR "$DEPLOY"/*cognito*.sh "$DEPLOY/tests/test_cognito.sh"
else
  echo "skip - shellcheck is not installed here (CI runs it)"
fi
# --- 1. Every script: identity, dry run by default, only our own pools ----------------------------------------
SCRIPTS=("60-cognito-pool.sh" "61-cognito-iam.sh" "cognito-create-therapist.sh therapist-demo Name" \
  "cognito-reset-therapist.sh therapist-demo" "cognito-check.sh" "cognito-teardown.sh --yes therabrief-users")
made_all
state 'p["users"]["therapist-demo"] = {"status": "CONFIRMED", "groups": ["therapist"], "totp": True, "attributes": {"custom:therapist_id": "therapist-demo"}}'
for spec in "${SCRIPTS[@]}"; do
  read -ra words <<<"$spec"
  FAKE_ACCOUNT=$OTHER_ACCT cog "${words[0]}" 0 "${words[@]:1}"
  check "${words[0]} refuses another account, even with DRY_RUN=0" refused "wrong AWS account"
  cog "${words[0]}" unset "${words[@]:1}"
  check "${words[0]} with no DRY_RUN set changes nothing and says so" bash -c "[ $rc -le 1 ] && grep -q 'DRY RUN' '$TMP/out'"
  check "${words[0]} with no DRY_RUN set makes no changing call" no_change
  for name in other-project-users other-project-admins therabrief-users-prod 'therabrief-users-test-' "therabrief-users'x" other; do
    COGNITO_POOL_NAME=$name cog "${words[0]}" 0 "${words[@]:1}"
    check "named: ${words[0]} refuses the pool name $name before any AWS call" \
      bash -c "[ $rc -ne 0 ] && grep -q 'COGNITO_POOL_NAME must be' '$TMP/out' && [ ! -s '$TMP/log' ]"
  done
done
# A pool that only took our name: not tagged as ours.
made_pool
state 'd["UserPoolTags"] = {}'
for spec in "${SCRIPTS[@]}"; do
  read -ra words <<<"$spec"
  cog "${words[0]}" 0 "${words[@]:1}"
  check "named: ${words[0]} does not touch a pool of our name without our tag" refused "is not tagged Project=therabrief"
done
# Two pools of the same name: Cognito allows it, we cannot know which one is meant.
made_pool
state 's["pools"]["us-east-1_SECOND000"] = json.loads(json.dumps(p))'
cog 60-cognito-pool.sh 0
check "two pools of our name: refused" refused "more than one user pool"
}

part_pool() {
# --- 2. The pool -----------------------------------------------------------------------------------------------
fresh
cog 60-cognito-pool.sh 1
check "pool dry run: passes and changes nothing" bash -c "[ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log'"
for want in '"Name": "therapist_id"' '"Mutable": false' "--mfa-configuration ON" "--software-token-mfa-configuration Enabled=true" \
  '"AllowAdminCreateUserOnly": true' '"DeletionProtection": "ACTIVE"' "create-user-pool-client" "--group-name therapist" "--group-name patient"; do
  check "pool dry run shows $want" out_has "$want"
done
made_pool
check "pool: created, and the script says it is as required" bash -c "[ $rc -eq 0 ] && grep -q 'the user pool is as required' '$TMP/out'"
check "named: MFA is set and read back before the app client and the groups, and no user is made" order \
  'create-user-pool |set-user-pool-mfa-config|get-user-pool-mfa-config|create-user-pool-client|create-group|admin-create-user' \
  "create-user-pool  set-user-pool-mfa-config get-user-pool-mfa-config create-user-pool-client create-group create-group get-user-pool-mfa-config"
pool_sent() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if eval(sys.argv[2]) else 1)' "$TMP/sent-create-user-pool.json" "$1"; }
client_sent() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if eval(sys.argv[2]) else 1)' "$TMP/sent-create-user-pool-client.json" "$1"; }
check "pool: deletion protection" pool_sent 'd["DeletionProtection"] == "ACTIVE"'
check "pool: no self sign-up" pool_sent 'd["AdminCreateUserConfig"]["AllowAdminCreateUserOnly"] is True'
check "pool: username only, case ignored" pool_sent \
  'd["UsernameConfiguration"] == {"CaseSensitive": False} and "AliasAttributes" not in d and "UsernameAttributes" not in d'
check "pool: recovery by an admin only" pool_sent 'd["AccountRecoverySetting"]["RecoveryMechanisms"] == [{"Name": "admin_only", "Priority": 1}]'
check "pool: the password rules of the frontend, temporary password 7 days" pool_sent \
  'd["Policies"]["PasswordPolicy"] == {"MinimumLength": 8, "RequireUppercase": True, "RequireLowercase": True, "RequireNumbers": True, "RequireSymbols": True, "TemporaryPasswordValidityDays": 7}'
check "named: the therapist and patient ids are immutable, the therapist name is not" pool_sent \
  '{a["Name"]: a["Mutable"] for a in d["Schema"]} == {"therapist_id": False, "patient_id": False, "therapist_name": True}'
check "client: no secret, password sign-in only, no token refresh" client_sent \
  'd["GenerateSecret"] is False and d["ExplicitAuthFlows"] == ["ALLOW_USER_PASSWORD_AUTH"]'
check "client: ID token 4 hours, 15 minutes per step, user existence hidden" client_sent \
  'd["IdTokenValidity"] == 4 and d["TokenValidityUnits"]["IdToken"] == "hours" and d["AuthSessionValidity"] == 15 and d["PreventUserExistenceErrors"] == "ENABLED"'
check "named: a user can write locale only" client_sent 'd["WriteAttributes"] == ["locale"]'
check "client: reads the name and the three custom fields" client_sent \
  'sorted(d["ReadAttributes"]) == ["custom:patient_id", "custom:therapist_id", "custom:therapist_name", "name"]'
check "pool: prints the issuer and the client id for PR 7" bash -c "
  grep -q 'AUTH_ISSUER=https://cognito-idp.us-east-1.amazonaws.com/us-east-1_NEW000001' '$TMP/out' && grep -q 'AUTH_AUDIENCE=fakeclientid' '$TMP/out'"
cog 60-cognito-pool.sh 0
check "pool: a second run changes nothing" bash -c "[ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log'"

fresh
state 's["mfa_sticks"] = False'
cog 60-cognito-pool.sh 0
check "named: MFA that does not read back as ON stops the script before the app client" bash -c "
  [ $rc -ne 0 ] && grep -q 'MFA' '$TMP/out' && ! grep -Eq 'create-user-pool-client|create-group' '$TMP/log'"
state 's["mfa_sticks"] = True'
cog 60-cognito-pool.sh 0
check "pool: the next run finishes a pool left without MFA" bash -c "[ $rc -eq 0 ] && grep -q 'set-user-pool-mfa-config' '$TMP/log'"
for mfa in OFF OPTIONAL; do
  made_all
  state "p['mfa']['MfaConfiguration'] = '$mfa'"
  for spec in "61-cognito-iam.sh" "cognito-create-therapist.sh therapist-demo Name" "cognito-check.sh"; do
    read -ra words <<<"$spec"
    type_password "$PASSWORD"
    cog "${words[0]}" 0 "${words[@]:1}"
    check "named: a pool with MFA $mfa is refused by ${words[0]}" refused "MfaConfiguration is $mfa, not ON"
  done
  state 'p["users"]["someone"] = {"groups": []}'
  cog 60-cognito-pool.sh 0
  check "named: MFA $mfa on a pool that has users is not repaired silently" refused "already has users"
done
made_pool
state 'p["mfa"]["SmsMfaConfiguration"] = {"SmsConfiguration": {}}'
cog cognito-check.sh 0
check "MFA by SMS next to the app is refused" refused "SmsMfaConfiguration"
}

part_drift() {
# AWS does not keep the order of the keys it was given: a real pool answers Priority before Name.
made_all
state 'd["AccountRecoverySetting"]["RecoveryMechanisms"] = [{"Priority": 1, "Name": "admin_only"}]'
cog cognito-check.sh 0
check "the same keys in another order are not a difference" ok
# Drift: every setting that matters is checked on the real pool.
drift() {
  made_all
  state "$2"
  cog cognito-check.sh 0
  check "drift is refused: $1" refused "$3"
}
drift "self sign-up" 'd["AdminCreateUserConfig"]["AllowAdminCreateUserOnly"] = False' AllowAdminCreateUserOnly
drift "email sign-in" 'd["UsernameAttributes"] = ["email"]' UsernameAttributes
drift "an alias" 'd["AliasAttributes"] = ["email"]' AliasAttributes
drift "hosted pages" 'd["Domain"] = "x"' Domain
drift "a Lambda trigger" 'd["LambdaConfig"] = {"PreSignUp": "x"}' LambdaConfig
drift "case-sensitive names" 'd["UsernameConfiguration"]["CaseSensitive"] = True' CaseSensitive
drift "a weaker password" 'd["Policies"]["PasswordPolicy"]["RequireSymbols"] = False' RequireSymbols
drift "no deletion protection" 'd["DeletionProtection"] = "INACTIVE"' DeletionProtection
drift "a mutable therapist id" '[a.update(Mutable=True) for a in d["SchemaAttributes"] if a["Name"] == "custom:therapist_id"]' custom:therapist_id
drift "a passkey as the first step" 'd["Policies"]["SignInPolicy"] = {"AllowedFirstAuthFactors": ["PASSWORD", "WEB_AUTHN"]}' SignInPolicy
drift "a client secret" 'c["ClientSecret"] = "do-not-print-me"' ClientSecret
check "a client secret is never printed" bash -c "! grep -q 'do-not-print-me' '$TMP/out'"
drift "token refresh" 'c["ExplicitAuthFlows"].append("ALLOW_REFRESH_TOKEN_AUTH")' ExplicitAuthFlows
drift "a writable name" 'c["WriteAttributes"].append("name")' WriteAttributes
drift "the default writable attributes" 'del c["WriteAttributes"]' WriteAttributes
drift "a longer sign-in" 'c["IdTokenValidity"] = 24' IdTokenValidity
drift "a second app client" 'p["clients"]["second"] = dict(c)' "app client"
drift "a missing group" 'p["groups"].remove("patient")' groups
}

part_iam() {
# --- 3. The IAM user and its key ------------------------------------------------------------------------------
POLICY="$DEPLOY/iam/records-cognito-policy.json"
policy_is() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); st=d["Statement"]; sys.exit(0 if eval(sys.argv[2]) else 1)' "$1" "$2"; }
check "named: the policy allows exactly the six Cognito actions" policy_is "$POLICY" \
  'len(st) == 1 and st[0]["Effect"] == "Allow" and sorted(st[0]["Action"]) == ["cognito-idp:AdminAddUserToGroup", "cognito-idp:AdminCreateUser", "cognito-idp:AdminDeleteSoftwareToken", "cognito-idp:AdminGetUser", "cognito-idp:AdminSetUserPassword", "cognito-idp:AdminUserGlobalSignOut"]'
check "named: the policy is for one pool, and only from the server's address" policy_is "$POLICY" \
  'st[0]["Resource"] == "arn:aws:cognito-idp:us-east-1:ACCT:userpool/POOL_ID" and st[0]["Condition"] == {"IpAddress": {"aws:SourceIp": "SERVER_IP/32"}}'
check "named: the shared instance role gets no Cognito, IAM or SSM action of ours" policy_is "$DEPLOY/iam/instance-policy.json" \
  'not [a for x in st for a in (x["Action"] if isinstance(x["Action"], list) else [x["Action"]]) if a.split(":")[0] in ("cognito-idp", "iam", "ssm", "sts", "*")]'
fresh
cog 61-cognito-iam.sh 1
check "iam dry run without a pool: passes, changes nothing, makes no file" bash -c "[ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log' && [ ! -e '$KEY_OUT' ]"
for want in "create-user --user-name therabrief-records-cognito" "put-user-policy" "cognito-idp:AdminSetUserPassword" "SERVER_IP/32" "one access key"; do
  check "iam dry run shows $want" out_has "$want"
done
cog 61-cognito-iam.sh 0
check "iam: refused without a pool" refused "run 60-cognito-pool.sh first"
made_all
check "iam: done" ok
check "iam: one inline policy, one key, nothing else" holds \
  'list(s["iam_user"]["policies"]) == ["therabrief-records-cognito"] and len(s["iam_user"]["keys"]) == 1'
check "iam: the policy sent has the real pool and address" policy_is "$TMP/sent-put-user-policy.json" \
  "st[0]['Resource'].endswith(':$ACCT:userpool/us-east-1_NEW000001') and st[0]['Condition']['IpAddress']['aws:SourceIp'] == '$SERVER_IP/32'"
check "iam: the key is in a file of mode 600, id then secret" bash -c "
  [ \"\$(stat -c %a '$KEY_OUT')\" = 600 ] && [ \"\$(cat '$KEY_OUT')\" = '$FAKE_KEY_ID
$FAKE_KEY_SECRET' ]"
check "iam: the server's address is not printed" bash -c "! grep -q '$SERVER_IP' '$TMP/out'"
cog 61-cognito-iam.sh 0
check "iam: a second run makes no second key" bash -c "[ $rc -eq 0 ] && ! grep -q 'create-access-key' '$TMP/log' && grep -q 'REPLACE_KEY=1' '$TMP/out'"
REPLACE_KEY=1 cog 61-cognito-iam.sh 0
check "iam: replacing a key never overwrites a key file" refused "exists"
rm -f "$KEY_OUT"
REPLACE_KEY=1 cog 61-cognito-iam.sh 1
check "iam dry run of a replacement: changes nothing" bash -c "[ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log' && [ ! -e '$KEY_OUT' ]"
REPLACE_KEY=1 cog 61-cognito-iam.sh 0
check "iam: REPLACE_KEY=1 deletes the old key, then makes one" order 'delete-access-key|create-access-key' "delete-access-key create-access-key"
made_pool
KEY_FILE="$REPO/key.txt" cog 61-cognito-iam.sh 0
check "named: the key file may not be inside the repository" refused "inside the repository"
check "the refused key file was not made" [ ! -e "$REPO/key.txt" ]
state 's["eip"] = None'
cog 61-cognito-iam.sh 0
check "iam: refused without the server's fixed address" refused "no Elastic IP"
}

part_iam_drift() {
refuse_iam() {
  made_all
  state "$2"
  cog cognito-check.sh 0
  check "iam is refused: $1" refused "$3"
}
refuse_iam "an attached policy" 's["iam_user"]["attached"] = ["arn:x"]' "attached policies"
refuse_iam "a second inline policy" 's["iam_user"]["policies"]["more"] = {}' "inline policies"
refuse_iam "a group" 's["iam_user"]["groups"] = ["admins"]' "groups"
refuse_iam "a console password" 's["iam_user"]["login"] = True' "console password"
refuse_iam "two keys" 's["iam_user"]["keys"] *= 2' "access key"
refuse_iam "no address in the live policy" 'del s["iam_user"]["policies"]["therabrief-records-cognito"]["Statement"][0]["Condition"]' "live policy"
refuse_iam "another address than the server's" 's["eip"] = "198.51.100.8"' "live policy"
for action in iam:CreateAccessKey iam:PutUserPolicy ssm:SendCommand ssm:StartSession cognito-idp:AdminSetUserPassword; do
  refuse_iam "named: the shared role may $action" "s['role']['allowed'] = ['$action']" "the shared role therabrief-ec2 may $action"
done
refuse_iam "another policy on the shared role" 's["role"]["attached"].append("arn:aws:iam::aws:policy/AdministratorAccess")' "shared role"
refuse_iam "a policy on the shared role that denies and allows" 's["role"]["attached"].append("arn:aws:iam::x:policy/mixed")' "shared role"
made_all
state 's["role"]["attached"] = ["arn:aws:iam::x:policy/guardrail", "arn:aws:iam::x:policy/one-deny", *s["role"]["attached"]]'
cog cognito-check.sh 0
check "an attached policy that only denies is accepted (the course's guardrail)" ok
state 's["role"]["attached"].pop()'
cog cognito-check.sh 0
check "the shared role without the SSM core policy is not the role of 40-iam.sh" refused "SSM core policy"
made_all
state 's["session_document"] = {"inputs": {"s3BucketName": "", "cloudWatchLogGroupName": "logs"}}'
cog cognito-check.sh 0
check "named: session logging that is on is refused" refused "session logging"
made_pool
state 's["session_document"] = {"inputs": {"s3BucketName": "logs", "cloudWatchLogGroupName": ""}}'
cog 61-cognito-iam.sh 0
check "named: no key is made while session logging is on" refused "session logging"
made_all
state 's["session_document"] = {"inputs": {"s3BucketName": "", "cloudWatchLogGroupName": ""}}'
cog cognito-check.sh 0
check "the check passes on a finished setup, and changes nothing" bash -c "[ $rc -eq 0 ] && grep -q 'Cognito setup ok' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
}

part_therapists() {
# --- 4. Therapists --------------------------------------------------------------------------------------------
made_pool
cog cognito-create-therapist.sh 1 therapist-demo "Fake Dr. Ronit"
check "create therapist dry run: asks for nothing and changes nothing" bash -c "[ $rc -eq 0 ] && ! grep -qi 'type' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
type_password "$PASSWORD"
cog cognito-create-therapist.sh 0 Therapist-Demo "דר רונית"
check "create therapist: user and group" bash -c "[ $rc -eq 0 ]"
created() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if eval(sys.argv[2]) else 1)' "$TMP/sent-admin-create-user.json" "$1"; }
check "create therapist: the id as given, the name, no message sent" created \
  '{a["Name"]: a["Value"] for a in d["UserAttributes"]} == {"name": "דר רונית", "custom:therapist_id": "Therapist-Demo"} and d["MessageAction"] == "SUPPRESS" and d["Username"] == "therapist-demo"'
check "create therapist: the typed password is the temporary one" created "d['TemporaryPassword'] == '$PASSWORD'"
check "create therapist: in the group therapist only" holds 'p["users"]["therapist-demo"]["groups"] == ["therapist"]'
check "create therapist: the display name is not printed" bash -c "! grep -q 'רונית' '$TMP/out'"
cog cognito-create-therapist.sh 0 Therapist-Demo "דר רונית"
check "create therapist: an existing login is refused" refused "already has a login"
state 'p["users"]["therapist-demo"]["groups"] = []'
cog cognito-create-therapist.sh 0 Therapist-Demo "דר רונית"
check "create therapist: a run that stopped before the group is finished, with the same password" bash -c "
  [ $rc -eq 0 ] && grep -q 'admin-add-user-to-group' '$TMP/log' && ! grep -q 'admin-create-user' '$TMP/log'"
cog cognito-create-therapist.sh 0 THERAPIST-demo "x"
check "create therapist: a username of another therapist id is refused" refused "belongs to another"
for bad in "../x|Name" "a b|Name" "|Name" "therapist-demo|" "therapist-demo|   "; do
  cog cognito-create-therapist.sh 0 "${bad%%|*}" "${bad#*|}"
  check "create therapist refuses the id and name '$bad' before any AWS call" bash -c "[ $rc -ne 0 ] && [ ! -s '$TMP/log' ]"
done
for bad in short1! alllower1! ALLUPPER1! NoDigits!! NoSymbol11 'Has Space1!'; do
  type_password "$bad"
  cog cognito-create-therapist.sh 0 therapist-b Name
  check "a temporary password that breaks the rules is refused ($bad)" refused "password must have"
  check "and it is not repeated ($bad)" bash -c "! grep -Fq -- '$bad' '$TMP/out'"
done
type_password "$PASSWORD" "${PASSWORD}x"
cog cognito-create-therapist.sh 0 therapist-b Name
check "two different typed passwords are refused" refused "not the same"

state 'p["users"]["therapist-demo"]["totp"] = True; p["users"]["p-abc234"] = {"status": "CONFIRMED", "groups": ["patient"], "totp": True, "attributes": {"custom:patient_id": "P1", "custom:therapist_id": "p-abc234"}}'
cog cognito-reset-therapist.sh 1 Therapist-Demo
check "reset dry run: changes nothing, shows the four steps" bash -c "
  [ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log' && [ \"\$(grep -c '^\[dry-run\]' '$TMP/out')\" -eq 4 ]"
type_password "$PASSWORD"
cog cognito-reset-therapist.sh 0 Therapist-Demo
check "reset: password off, app disconnected, temporary password, signed out" order \
  'admin-set-user-password|admin-delete-software-token|admin-user-global-sign-out' \
  "admin-set-user-password admin-delete-software-token admin-set-user-password admin-user-global-sign-out"
check "reset: ends with a temporary password and no app" holds \
  'p["users"]["therapist-demo"]["status"] == "FORCE_CHANGE_PASSWORD" and not p["users"]["therapist-demo"]["totp"]'
check "reset: the last password sent is the typed one, temporary" bash -c "
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d[\"Password\"] == sys.argv[2] and d[\"Permanent\"] is False else 1)' '$TMP/sent-admin-set-user-password.json' '$PASSWORD'"
cog cognito-reset-therapist.sh 0 Therapist-Demo
check "reset: works without a connected app" ok
state 's["fail"] = ["admin-user-global-sign-out"]'
cog cognito-reset-therapist.sh 0 Therapist-Demo
check "reset: a step that fails is a failure, without the account id" bash -c "[ $rc -ne 0 ] && grep -q 'AccessDenied' '$TMP/out' && ! grep -q '$ACCT' '$TMP/out'"
state 's["fail"] = []'
cog cognito-reset-therapist.sh 0 p-abc234
check "named: a patient's login cannot be reset with the therapist script" refused "not a therapist"
cog cognito-reset-therapist.sh 0 nobody
check "reset: no such login" refused "no login"
}

part_teardown() {
# --- 5. Teardown ---------------------------------------------------------------------------------------------
made_all
cog cognito-teardown.sh 0
check "teardown without --yes is a dry run" bash -c "[ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log' && grep -q 'delete-user-pool' '$TMP/out'"
cog cognito-teardown.sh 0 --yes therabrief-users-test-a
check "teardown --yes with another pool name is refused" bash -c "[ $rc -ne 0 ] && [ ! -s '$TMP/log' ]"
cog cognito-teardown.sh 0 --yes therabrief-users
check "teardown: the key first, then the policy, the user, and the pool" order \
  'delete-access-key|delete-user-policy|delete-user |update-user-pool|delete-user-pool' \
  "delete-access-key delete-user-policy delete-user  update-user-pool delete-user-pool"
check "teardown: MFA stays ON in the update that turns deletion protection off" bash -c "
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d[\"MfaConfiguration\"] == \"ON\" and d[\"DeletionProtection\"] == \"INACTIVE\" and d[\"AdminCreateUserConfig\"][\"AllowAdminCreateUserOnly\"] else 1)' '$TMP/sent-update-user-pool.json'"
check "named: teardown leaves the other project's pool" holds 'list(s["pools"]) == ["us-east-1_FOREIGN00"] and s["iam_user"] is None'
cog cognito-teardown.sh 0 --yes therabrief-users
check "teardown: a second run finds nothing" bash -c "[ $rc -eq 0 ] && ! grep -Eq '$MUTATING' '$TMP/log'"
# While the site uses the pool, it is not deleted. A copy of deploy/, so the real app.env.ec2 is not changed.
mkdir -p "$TMP/repo"
cp -r "$DEPLOY" "$TMP/repo/deploy"
sed -i 's/^AUTH_MODE=.*/AUTH_MODE=cognito/' "$TMP/repo/deploy/app.env.ec2"
made_all
DEPLOY="$TMP/repo/deploy" cog cognito-teardown.sh 0 --yes therabrief-users
check "named: teardown refuses the real pool while AUTH_MODE is cognito" refused "AUTH_MODE"
DEPLOY="$TMP/repo/deploy" cog cognito-check.sh 0
check "the check refuses an issuer in app.env.ec2 that is not this pool's" refused "AUTH_ISSUER"
sed -i -e 's#^AUTH_ISSUER=.*#AUTH_ISSUER=https://cognito-idp.us-east-1.amazonaws.com/us-east-1_NEW000001#' \
  -e 's/^AUTH_AUDIENCE=.*/AUTH_AUDIENCE=fakeclientid0000000000001/' "$TMP/repo/deploy/app.env.ec2"
DEPLOY="$TMP/repo/deploy" cog cognito-check.sh 0
check "the check passes with this pool's issuer and client" ok

# --- 6. A throwaway pool --------------------------------------------------------------------------------------
export COGNITO_POOL_NAME=therabrief-users-test-a1
fresh
cog 60-cognito-pool.sh 0
check "throwaway: a pool of its own name" holds 'd["Name"] == "therabrief-users-test-a1"'
cog 61-cognito-iam.sh 0
check "throwaway: an IAM user of its own" holds 's["iam_user"]["name"] == "therabrief-records-cognito-test-a1"'
type_password "$PASSWORD"
cog cognito-create-therapist.sh 0 therapist-demo Name
check "throwaway: a therapist" ok
cog cognito-teardown.sh 0 --yes therabrief-users-test-a1
check "throwaway: torn down" holds 'list(s["pools"]) == ["us-east-1_FOREIGN00"] and s["iam_user"] is None'
unset COGNITO_POOL_NAME
}

part_server() {
# --- 7. The key on the server ---------------------------------------------------------------------------------
# A copy, a fake root and a fake aws that knows the key. typist.py gives the script a terminal and types.
ETC="$TMP/etc"
mkdir -p "$TMP/serverbin"
printf '#!/usr/bin/env bash\necho "${FAKE_UID:-0}"\n' >"$TMP/serverbin/id"
cat >"$TMP/serverbin/aws" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE_LOG"
[[ $AWS_ACCESS_KEY_ID == "$FAKE_KEY_ID" && $AWS_SECRET_ACCESS_KEY == "$FAKE_KEY_SECRET" && -z ${AWS_SESSION_TOKEN:-} ]] ||
  { echo "An error occurred (InvalidClientTokenId) $AWS_SECRET_ACCESS_KEY" >&2; exit 254; }
echo "arn:aws:iam::$FAKE_ACCOUNT:user/${FAKE_KEY_OWNER:-therabrief-records-cognito}"
FAKE
chmod +x "$TMP/serverbin/"*
cat >"$TMP/typist.py" <<'PY'
import os, pty, sys, time
lines = sys.argv[1].split("|")
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
seen = b""
try:
    while True:
        chunk = os.read(fd, 4096)
        if not chunk:
            break
        seen += chunk
        while lines and seen.count(b"(hidden)") > len(sys.argv[1].split("|")) - len(lines):
            time.sleep(0.05)
            os.write(fd, lines.pop(0).encode() + b"\n")
except OSError:
    pass
sys.stdout.buffer.write(seen)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
server_fresh() { rm -rf "$ETC"; mkdir -m 700 "$ETC"; echo "AWS_REGION=us-east-1" >"$ETC/app.env"; }
# server DRY_RUN TYPED
server() {
  : >"$TMP/log"
  rc=0
  PATH="$TMP/serverbin:$PATH" DRY_RUN=$1 ETC_DIR="$ETC" python3 "$TMP/typist.py" "$2" bash "$DEPLOY/cognito-server-key.sh" >"$TMP/out" 2>&1 || rc=$?
  cat "$TMP/out" >>"$ALL_OUT"
}
KEYFILE="$ETC/records-cognito.env"
server_fresh
server 1 "x|x"
check "server key dry run: asks nothing and writes nothing" bash -c "[ $rc -eq 0 ] && ! grep -q '(hidden)' '$TMP/out' && [ ! -e '$KEYFILE' ] && [ ! -s '$TMP/log' ]"
server 0 "$FAKE_KEY_ID|$FAKE_KEY_SECRET"
check "server key: written with both values, mode 600" bash -c "
  [ $rc -eq 0 ] && [ \"\$(stat -c %a '$KEYFILE')\" = 600 ] && [ \"\$(cat '$KEYFILE')\" = 'COGNITO_ACCESS_KEY_ID=$FAKE_KEY_ID
COGNITO_SECRET_ACCESS_KEY=$FAKE_KEY_SECRET' ]"
check "server key: nothing else is left in the folder" bash -c "[ \"\$(ls '$ETC' | paste -sd' ')\" = 'app.env records-cognito.env' ]"
check "server key: the key is never an argument" bash -c "! grep -Fq -e '$FAKE_KEY_ID' -e '$FAKE_KEY_SECRET' '$TMP/log'"
before=$(sha256sum "$KEYFILE")
for typed in "AKIAshort|$FAKE_KEY_SECRET" "$FAKE_KEY_ID|short" "$FAKE_KEY_ID|$(printf 'z%.0s' {1..40})"; do
  server 0 "$typed"
  check "server key: a wrong value is refused and the old file stays" bash -c "[ $rc -ne 0 ] && [ \"\$(sha256sum '$KEYFILE')\" = '$before' ]"
done
FAKE_KEY_OWNER=roi server 0 "$FAKE_KEY_ID|$FAKE_KEY_SECRET"
check "named: another user's key is refused" bash -c "[ $rc -ne 0 ] && grep -q 'another user' '$TMP/out' && [ \"\$(sha256sum '$KEYFILE')\" = '$before' ]"
FAKE_UID=1000 server 0 "$FAKE_KEY_ID|$FAKE_KEY_SECRET"
check "server key: refused when not root" bash -c "[ $rc -ne 0 ] && grep -q 'as root' '$TMP/out'"
server_fresh
chmod 755 "$ETC"
server 0 "$FAKE_KEY_ID|$FAKE_KEY_SECRET"
check "named: a folder that others can open is refused" bash -c "[ $rc -ne 0 ] && [ ! -e '$KEYFILE' ]"
server_fresh
rc=0
PATH="$TMP/serverbin:$PATH" DRY_RUN=0 ETC_DIR="$ETC" bash "$DEPLOY/cognito-server-key.sh" >"$TMP/out" 2>&1 < <(printf '%s\n%s\n' "$FAKE_KEY_ID" "$FAKE_KEY_SECRET") || rc=$?
check "named: refused without a terminal (Run Command keeps what it is given)" bash -c "[ $rc -ne 0 ] && grep -q 'terminal' '$TMP/out' && [ ! -e '$KEYFILE' ]"
}

case $PART in
  guards | pool | drift | iam | iam_drift | therapists | teardown | server) "part_$PART" ;;
  *) echo "no such part: $PART" >&2; exit 2 ;;
esac

# --- 8. After every part: nothing secret in any output above --------------------------------------------------------------------
check "named: no output has a password, a key or the account id" bash -c "
  [ -s '$ALL_OUT' ] && ! grep -Fq -e '$PASSWORD' -e '$FAKE_KEY_ID' -e '$FAKE_KEY_SECRET' -e '$ACCT' '$ALL_OUT'"
check "no script leaves a temporary file" [ -z "$(ls -A "$TMP/work")" ]

echo
if (( failures )); then
  echo "$failures test(s) failed"
  exit 1
fi
