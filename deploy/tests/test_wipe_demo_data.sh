#!/usr/bin/env bash
# Tests for deploy/wipe-demo-data.sh. No AWS call is possible: a fake `aws` comes first on PATH, logs its
# arguments and answers from canned data, and the AWS credentials are pointed at nothing.
# Run from anywhere: bash deploy/tests/test_wipe_demo_data.sh
set -uo pipefail
unset DRY_RUN CONFIRM_WIPE

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# The script runs from a copy whose app.env.ec2 has the dev login; part 8 has one in Cognito mode.
DEPLOY="$TMP/dev/deploy"
mkdir -p "$TMP/dev"
cp -r "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" "$DEPLOY"
sed -i -e 's/^AUTH_MODE=.*/AUTH_MODE=dev/' -e 's/^AUTH_ISSUER=.*/AUTH_ISSUER=therabrief-dev/' \
  -e 's/^AUTH_AUDIENCE=.*/AUTH_AUDIENCE=therabrief-dev/' "$TMP/dev/deploy/app.env.ec2"
failures=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; failures=$((failures + 1)); }
check() { local name=$1; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

ACCT=$(printf '%012d' 0)
OTHER_ACCT=$(printf '%012d' 1)
BUCKET="therabrief-files-$ACCT-us-east-1"

# --- Fake aws: a table is present while its marker file exists; a fresh account has all four -----
mkdir -p "$TMP/bin" "$TMP/state"
cat >"$TMP/bin/aws" <<'FAKE'
#!/usr/bin/env bash
# Fake aws: logs its arguments, answers from canned data, never contacts AWS.
printf '%s\n' "$*" >>"$FAKE_LOG"
query="" table="" prev=""
for arg in "$@"; do
  [[ $prev == --query ]] && query=$arg
  [[ $prev == --table-name ]] && table=$arg
  prev=$arg
done
case "$1 ${2:-}" in
  "sts get-caller-identity")
    if [[ $query == Account ]]; then echo "$FAKE_ACCOUNT"
    else printf '%s\t%s\n' "$FAKE_ACCOUNT" "${FAKE_ARN:-arn:aws:iam::$FAKE_ACCOUNT:user/roi}"; fi ;;
  "dynamodb describe-table")
    if [[ ! -e $FAKE_STATE/has-$table ]]; then
      echo "An error occurred (ResourceNotFoundException) when calling the DescribeTable operation" >&2; exit 254
    fi
    # A new table reports CREATING for its first two checks, then ACTIVE. Its index: CREATING, unless
    # FAKE_NEVER_ACTIVE is set. The counts are kept per table in the state directory.
    polls=$(( $(cat "$FAKE_STATE/polls-$table-$query" 2>/dev/null || echo 0) + 1 ))
    echo "$polls" >"$FAKE_STATE/polls-$table-$query"
    if [[ $query == *TableStatus* ]]; then
      if (( polls < 3 )); then echo CREATING; else echo ACTIVE; fi
    elif [[ $query == *IndexStatus* ]]; then
      if [[ -n ${FAKE_NEVER_ACTIVE:-} || $polls -lt 3 ]]; then echo CREATING; else echo ACTIVE; fi
    fi ;;
  "dynamodb delete-table") rm -f "$FAKE_STATE/has-$table" ;;
  "dynamodb create-table") : >"$FAKE_STATE/has-$table" ;;
  "dynamodb scan") echo 7 ;;
  "s3api list-objects-v2") echo 2 ;;
  *) : ;;
esac
FAKE
chmod +x "$TMP/bin/aws"

# --- Helpers ---------------------------------------------------------------------------------------
write_env() {
  cat >"$TMP/deploy.env" <<ENV
EXPECTED_ACCOUNT_ID=$ACCT
EXPECTED_USER_ARN_SUFFIX=:user/roi
AWS_REGION=us-east-1
DEPLOY_WAIT_SECONDS=180
DEPLOY_CHECK_TIMEOUT_SECONDS=10
SSM_DEPLOY_TIMEOUT_SECONDS=1200
ENV
}
fresh_account() {
  rm -f "$TMP/state"/has-*
  local t
  for t in therabrief-patients therabrief-notes therabrief-appointments therabrief-assistant-actions; do : >"$TMP/state/has-$t"; done
}
# wipe [VAR=value...]: runs the script with DRY_RUN and CONFIRM_WIPE unset, then the settings given.
wipe() {
  : >"$TMP/log"
  rm -f "$TMP/state"/polls-*
  env -u DRY_RUN -u CONFIRM_WIPE FAKE_LOG="$TMP/log" FAKE_STATE="$TMP/state" FAKE_ACCOUNT="$ACCT" WAIT_POLL_SECONDS=0 \
    PATH="$TMP/bin:$PATH" DEPLOY_ENV="$TMP/deploy.env" AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null \
    "$@" bash "$DEPLOY/wipe-demo-data.sh" >"$TMP/out" 2>&1
}
out_has() { grep -Fq -- "$1" "$TMP/out"; }
# Calls that change AWS. Dry-run lines are printed, not run, so they never reach the log.
MUTATING='^(dynamodb (delete|create|update)-table|s3 rm|s3api (put|delete))'
log_has_no_change() { ! grep -Eq "$MUTATING" "$TMP/log"; }
# The fake's own shell: sources the wipe script (its main runs only as a command) with the fakes on PATH.
sourced() {
  # cd first: the script finds lib.sh from its own path, which inside bash -c is only the directory of $0.
  bash -c "
    cd '$DEPLOY'
    export DEPLOY_ENV='$TMP/deploy.env' PATH='$TMP/bin:$PATH' FAKE_LOG='$TMP/log' FAKE_STATE='$TMP/state' FAKE_ACCOUNT='$ACCT'
    source '$DEPLOY/wipe-demo-data.sh'
    $1"
}

write_env
fresh_account

# --- 1. Static checks ------------------------------------------------------------------------------
check "the S3 allowlist is exactly audio/, transcripts/ and pdf/" \
  grep -Fq 'readonly -a WIPE_S3_PREFIXES=("audio/" "transcripts/" "pdf/")' "$DEPLOY/wipe-demo-data.sh"
check "the wipe script sources lib.sh and calls check_identity" bash -c "
  grep -Fq 'source \"\$(dirname \"\$0\")/lib.sh\"' '$DEPLOY/wipe-demo-data.sh' && grep -Eq '^ *check_identity$' '$DEPLOY/wipe-demo-data.sh'"
check "the key schemas are defined once, in lib.sh" bash -c "
  ! grep -Eq 'KeyType=' '$DEPLOY/20-data.sh' '$DEPLOY/wipe-demo-data.sh' && grep -q 'KeyType=' '$DEPLOY/lib.sh'"
check "the S3 deletion is written once, inside delete_s3_prefix" bash -c "
  [ \"\$(grep -c 'aws s3 rm' '$DEPLOY/wipe-demo-data.sh')\" -eq 1 ]"
if command -v shellcheck >/dev/null; then
  check "shellcheck passes on the wipe script, lib.sh and 20-data.sh" \
    shellcheck -x -P SCRIPTDIR "$DEPLOY/wipe-demo-data.sh" "$DEPLOY/lib.sh" "$DEPLOY/20-data.sh"
else
  echo "skip - shellcheck is not installed here (run it before the commit)"
fi

# --- 2. Dry run by default: counts are printed, nothing is changed --------------------------------
wipe
check "a dry run exits 0" [ "$?" -eq 0 ]
check "a dry run prints the item counts of the four tables" bash -c "
  grep -Fq 'therabrief-notes: 7 items' '$TMP/out' && grep -Fq 'therabrief-patients: 7 items' '$TMP/out' &&
  grep -Fq 'therabrief-appointments: 7 items' '$TMP/out' &&
  grep -Fq 'therabrief-assistant-actions: 7 items' '$TMP/out'"
check "a dry run prints the object counts of the three prefixes" bash -c "
  grep -Fq 's3://$BUCKET/audio/: 2 objects' '$TMP/out' && grep -Fq 's3://$BUCKET/pdf/: 2 objects' '$TMP/out'"
check "a dry run prints the delete it would do" \
  out_has "[dry-run] aws dynamodb delete-table --table-name therabrief-notes"
check "a dry run changes nothing" log_has_no_change
check "a dry run says it is a dry run" out_has "DRY RUN"

# --- 3. A real run needs DRY_RUN=0 and the confirmation word --------------------------------------
wipe DRY_RUN=0
check "a real run without CONFIRM_WIPE is refused" out_has "CONFIRM_WIPE=delete-demo-data"
check "a refused real run changes nothing" log_has_no_change
wipe DRY_RUN=0 CONFIRM_WIPE=yes
check "a wrong confirmation word is refused" out_has "CONFIRM_WIPE=delete-demo-data"
check "a wrong confirmation word changes nothing" log_has_no_change
wipe FAKE_ACCOUNT="$OTHER_ACCT" DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "another account is refused even with the confirmation" out_has "wrong AWS account"
check "another account: nothing is deleted" log_has_no_change
wipe FAKE_ARN="arn:aws:iam::$ACCT:root" DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "root is refused" out_has "refusing to run as the root user"
check "root: nothing is deleted" log_has_no_change

# --- 4. The real run: each table deleted and created again, the three prefixes deleted -------------
wipe DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "a real run exits 0" [ "$?" -eq 0 ]
check "a real run deletes each of the four tables once" bash -c "
  [ \"\$(grep -c '^dynamodb delete-table ' '$TMP/log')\" -eq 4 ]"
check "a real run creates the four tables in the order of 20-data.sh" bash -c "
  grep '^dynamodb create-table ' '$TMP/log' | awk '{print \$4}' | paste -sd, - |
  grep -qx 'therabrief-patients,therabrief-notes,therabrief-appointments,therabrief-assistant-actions'"
check "a real run waits until each table and its index are ACTIVE" bash -c "
  [ \"\$(grep -c 'describe-table .*TableStatus' '$TMP/log')\" -eq 12 ] &&
  [ \"\$(grep -c 'describe-table .*IndexStatus' '$TMP/log')\" -eq 12 ]"
check "a real run ends with the four tables ACTIVE, and says so" out_has "therabrief-assistant-actions and its indexes are ACTIVE"
check "a real run turns time to live on again for the actions table" bash -c "
  grep -Fq 'dynamodb update-time-to-live --table-name therabrief-assistant-actions --time-to-live-specification Enabled=true,AttributeName=expires_at' '$TMP/log'"
check "a real run deletes exactly the three allowlisted prefixes" bash -c "
  [ \"\$(grep -c '^s3 rm ' '$TMP/log')\" -eq 3 ] &&
  grep -Fq 's3 rm s3://$BUCKET/audio/ --recursive' '$TMP/log' &&
  grep -Fq 's3 rm s3://$BUCKET/transcripts/ --recursive' '$TMP/log' &&
  grep -Fq 's3 rm s3://$BUCKET/pdf/ --recursive' '$TMP/log'"
check "a real run never touches clinic/" bash -c "! grep -Fq 'clinic' '$TMP/log'"

wipe DRY_RUN=0 CONFIRM_WIPE=delete-demo-data FAKE_NEVER_ACTIVE=1 INDEX_WAIT_SECONDS=0
check "a real run whose index never becomes ACTIVE stops, and names the table" \
  out_has "ERROR: table therabrief-patients is not ACTIVE after 0 seconds"
check "a real run that stops while waiting deletes no S3 object" bash -c "! grep -q '^s3 rm' '$TMP/log'"

# --- 5. Idempotent: a second run, and a run on an account with no tables --------------------------
wipe DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "a second real run exits 0" [ "$?" -eq 0 ]
rm -f "$TMP/state"/has-*
wipe DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "a run with no tables creates the four and deletes none" bash -c "
  [ \"\$(grep -c '^dynamodb create-table ' '$TMP/log')\" -eq 4 ] && [ \"\$(grep -c '^dynamodb delete-table ' '$TMP/log')\" -eq 0 ]"
check "a run with no tables exits 0 and says the tables are gone" out_has "is already gone"

# --- 6. Named: the S3 allowlist refuses clinic/ and everything that is not exactly allowlisted -----
fresh_account
# shellcheck disable=SC2016 # the $prefix and $0-free text is for the sourced shell, not this one
out=$(sourced '
  for prefix in "clinic/" "clinic/handbook/cancellations.md" "clinic" "" "/" "*" "audio" "audio/x" "pdf/x" \
    "transcripts/../clinic/" "audio/../clinic/" "clinic/audio/"; do
    s3_prefix_allowed "$prefix" && echo "ALLOWED: $prefix"
  done
  for prefix in "audio/" "transcripts/" "pdf/"; do
    s3_prefix_allowed "$prefix" || echo "REFUSED: $prefix"
  done' 2>&1)
# shellcheck disable=SC2016 # "$1" is read by the inner bash, which gets the output as its argument
check "named: the S3 allowlist refuses clinic/ and every prefix that is not exactly audio/, transcripts/ or pdf/" \
  bash -c '! grep -q "^ALLOWED" <<<"$1"' _ "$out"
# shellcheck disable=SC2016 # "$1" is read by the inner bash, which gets the output as its argument
check "named: the three allowlisted prefixes are accepted" bash -c '! grep -q "^REFUSED" <<<"$1"' _ "$out"
: >"$TMP/log"
sourced 'delete_s3_prefix clinic/' >"$TMP/out" 2>&1
check "named: deleting under clinic/ is refused, and no S3 call is made" bash -c "
  grep -Fq \"refusing to delete under 'clinic/'\" '$TMP/out' && ! grep -q '^s3 rm' '$TMP/log'"

# --- 7. APP_ENV must be dev -----------------------------------------------------------------------
printf 'APP_ENV=production\n' >"$TMP/prod.env"
printf 'APP_ENV=dev\n' >"$TMP/dev.env"
fails() { ! sourced "$1" >/dev/null 2>&1; }
check "named: an APP_ENV other than dev stops the wipe" fails "require_dev_app_env '$TMP/prod.env'"
check "APP_ENV=dev is accepted" sourced "require_dev_app_env '$TMP/dev.env'"
check "the instance's app.env.ec2 says APP_ENV=dev" grep -qx 'APP_ENV=dev' "$DEPLOY/app.env.ec2"

# --- 8. Cognito mode: the patients' logins are deleted with their records, a therapist's never ------------
# A copy of deploy/ whose app.env.ec2 is in Cognito mode, and the made-up account of test_cognito.sh in front of the
# fake above, for cognito-idp only.
fresh_account
wipe DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "named: dev mode makes no Cognito call" bash -c "! grep -q '^cognito-idp' '$TMP/log'"
mkdir -p "$TMP/copy"
cp -r "$DEPLOY" "$TMP/copy/deploy"
sed -i -e 's/^AUTH_MODE=.*/AUTH_MODE=cognito/' \
  -e 's#^AUTH_ISSUER=.*#AUTH_ISSUER=https://cognito-idp.us-east-1.amazonaws.com/us-east-1_OURS00000#' "$TMP/copy/deploy/app.env.ec2"
mv "$TMP/bin/aws" "$TMP/bin/aws-tables"
cp "$DEPLOY/tests/fake_cognito_aws.py" "$TMP/bin/aws-cognito"
# shellcheck disable=SC2016 # the variables belong to the generated fake
printf '#!/usr/bin/env bash\nif [[ $1 == cognito-idp ]]; then FAKE_STATE="$FAKE_STATE/cognito.json" exec python3 "%s" "$@"; fi\nexec "%s" "$@"\n' \
  "$TMP/bin/aws-cognito" "$TMP/bin/aws-tables" >"$TMP/bin/aws"
chmod +x "$TMP/bin/"*
cognito_account() {
  fresh_account
  python3 - "$TMP/state/cognito.json" "$1" <<'PY'
import json, sys
def login(group): return {"status": "CONFIRMED", "groups": [group], "attributes": {}}
ours = {"describe": {"Name": "therabrief-users", "UserPoolTags": {"Project": "therabrief"}},
        "users": {"p-abc234": login("patient"), "p-xyz789": login("patient"), "therapist-demo": login("therapist")}}
foreign = {"describe": {"Name": "other-project-users"}, "users": {"p-abc234": login("patient")}}
s = {"pools": {"us-east-1_OURS00000": ours, "us-east-1_FOREIGN00": foreign}}
exec(sys.argv[2])
json.dump(s, open(sys.argv[1], "w"))
PY
}
cognito_holds() { python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); sys.exit(0 if eval(sys.argv[2]) else 1)' "$TMP/state/cognito.json" "$1"; }
REAL_DEPLOY=$DEPLOY DEPLOY="$TMP/copy/deploy"
cognito_account ""
wipe FAKE_DIR="$TMP"
check "cognito dry run: says how many patient logins it would delete, and deletes none" bash -c "
  grep -q '2 patient logins' '$TMP/out' && ! grep -q 'admin-delete-user' '$TMP/log'"
check "cognito dry run: changes nothing" log_has_no_change
wipe FAKE_DIR="$TMP" DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
check "named: a real run deletes the patient logins, and keeps the therapist's and the other project's" cognito_holds \
  'list(s["pools"]["us-east-1_OURS00000"]["users"]) == ["therapist-demo"] and len(s["pools"]["us-east-1_FOREIGN00"]["users"]) == 1'
check "the logins are deleted before the tables" bash -c "
  [ \"\$(grep -nE 'admin-delete-user' '$TMP/log' | tail -1 | cut -d: -f1)\" -lt \"\$(grep -n 'delete-table' '$TMP/log' | head -1 | cut -d: -f1)\" ]"
check "after a wipe in Cognito mode it points at the app's button, not at seed-demo" bash -c "
  grep -q 'add the patients in the app' '$TMP/out' && ! grep -q 'Next: seed-demo' '$TMP/out'"
# wipe_refused NAME ACCOUNT_CHANGE MESSAGE
wipe_refused() {
  cognito_account "$2"
  wipe FAKE_DIR="$TMP" DRY_RUN=0 CONFIRM_WIPE=delete-demo-data
  check "named: $1: refused, nothing is deleted" bash -c "grep -q '$3' '$TMP/out' && ! grep -Eq 'admin-delete-user|delete-table|^s3 rm' '$TMP/log'"
}
wipe_refused "a login in the patient group that is not a patient's" 'ours["users"]["therapist-demo"]["groups"].append("patient")' "does not look like"
wipe_refused "a pool that is not ours" 's["pools"]["us-east-1_OURS00000"] = foreign' "user pool"
wipe_refused "an issuer that is not the pool found by name" 's["pools"]["us-east-1_OTHER0000"] = s["pools"].pop("us-east-1_OURS00000")' "AUTH_ISSUER"
DEPLOY=$REAL_DEPLOY

echo
if (( failures )); then
  echo "$failures test(s) failed"
  exit 1
fi
echo "all wipe tests passed"
