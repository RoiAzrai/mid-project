#!/usr/bin/env bash
# Tests for the deploy scripts. No AWS call is possible: a fake `aws` (and fake docker, curl and
# session-manager-plugin) come first on PATH, only log their arguments and answer from canned data;
# AWS credentials and config are pointed at nothing. Needs only bash, coreutils, tar and python3.
# Run from anywhere: bash deploy/tests/test_dry_run.sh
set -uo pipefail

DEPLOY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$DEPLOY/.." && pwd)"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
failures=0

pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1"; failures=$((failures + 1)); }
check() { local name=$1; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

# --- Fake account (AWS's all-zero dummy, built at runtime so the repo has no 12-digit number) ---
ACCT=$(printf '%012d' 0)
OTHER_ACCT=$(printf '%012d' 1)

# --- Fakes ---------------------------------------------------------------------------------------
mkdir -p "$TMP/bin" "$TMP/home"
cat >"$TMP/bin/aws" <<'FAKE'
#!/usr/bin/env bash
# Fake aws: logs its arguments, answers from canned data, never contacts AWS.
printf '%s\n' "$*" >>"$FAKE_LOG"
state=${FAKE_STATE:-empty}
if [[ " $* " == *" --dry-run "* ]]; then
  echo "An error occurred (DryRunOperation) when calling the operation: Request would have succeeded, but DryRun flag is set." >&2
  exit 254
fi
missing() { echo "An error occurred ($1) when calling the operation: not found" >&2; exit 254; }
query="" prev="" params=""
for arg in "$@"; do
  [[ $prev == --query ]] && query=$arg
  [[ $prev == --parameters ]] && params=${arg#file://}
  prev=$arg
done
have() { [[ $state == existing ]]; }
case "$1 ${2:-}" in
  "--version "*) echo "aws-cli/2.99.0 Python/3.12 Linux/6 exe/x86_64" ;;
  "sts get-caller-identity") printf '%s\t%s\n' "$FAKE_ACCOUNT" "${FAKE_ARN:-arn:aws:iam::$FAKE_ACCOUNT:user/roi}" ;;
  "ec2 describe-vpcs") echo vpc-0fake ;;
  "ec2 describe-subnets") echo subnet-0fake ;;
  "ec2 describe-security-groups") if have; then echo sg-0fake; else echo None; fi ;;
  "ec2 describe-security-group-rules")
    if ! have; then echo ""
    elif [[ $query == *'!IsEgress'* ]]; then echo sgr-0in80
    elif [[ $query == *'!('* ]]; then echo ""
    else echo sgr-0out443; fi ;;
  "ec2 describe-addresses")
    if ! have; then echo None
    elif [[ $query == *'Addresses[0]'* ]]; then printf 'eipalloc-0fake\t198.51.100.7\teipassoc-0fake\ti-0fake\n'
    else echo eipalloc-0fake; fi ;;
  "ec2 describe-instances") if have; then echo i-0fake; fi ;;
  "ec2 describe-volumes") if have; then echo vol-0fake; fi ;;
  "dynamodb describe-table") have || missing ResourceNotFoundException ;;
  "s3api head-bucket")
    have || { echo "An error occurred (404) when calling the HeadBucket operation: Not Found" >&2; exit 254; } ;;
  "s3api list-object-versions")
    # Dry run counts; a real teardown gets one version the first time, then an empty bucket.
    if [[ $query == length* ]]; then echo 3
    elif [[ ! -f $FAKE_DIR/listed ]]; then : >"$FAKE_DIR/listed"; echo '{"Objects":[{"Key":"pdf/x","VersionId":"null"}],"Quiet":true}'
    else echo '{"Objects":[],"Quiet":true}'; fi ;;
  "secretsmanager describe-secret") have || missing ResourceNotFoundException ;;
  "ecr describe-repositories") have || missing RepositoryNotFoundException ;;
  "ecr describe-images") missing ImageNotFoundException ;;
  "iam get-role") have || missing NoSuchEntity ;;
  "iam get-instance-profile") if have; then echo therabrief-ec2; else missing NoSuchEntity; fi ;;
  "iam list-role-policies") echo therabrief-ec2-app ;;
  "iam list-attached-role-policies") echo arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore ;;
  "ssm send-command") cp "$params" "$FAKE_DIR/params.json"; echo cmd-0fake ;;
  "ssm get-command-invocation")
    case $query in Status) echo Success ;; StandardOutputContent) echo "deployed" ;; *) echo "" ;; esac ;;
  *) : ;;
esac
FAKE
for tool in docker session-manager-plugin; do
  # shellcheck disable=SC2016 # $* and $FAKE_LOG belong to the generated fake, not to this script
  printf '#!/usr/bin/env bash\nprintf "%s %%s\\n" "$*" >>"$FAKE_LOG"\n' "$tool" >"$TMP/bin/$tool"
done
printf '#!/usr/bin/env bash\necho "curl must not be called" >&2\nexit 1\n' >"$TMP/bin/curl"
chmod +x "$TMP/bin/"*

# Dummy settings. A real deploy/deploy.env, if any, is never read.
write_env() {
  cat >"$TMP/deploy.env" <<EOF
EXPECTED_ACCOUNT_ID=$ACCT
EXPECTED_USER_ARN_SUFFIX=:user/roi
AWS_REGION=${1:-us-east-1}
INSTANCE_TYPE=t3.small
VOLUME_GB=20
SWAP_MB=2048
COMPOSE_VERSION=2.0.0
COMPOSE_SHA256=$(printf '%064d' 0)
DEPLOY_WAIT_SECONDS=180
DEPLOY_CHECK_TIMEOUT_SECONDS=10
SSM_DEPLOY_TIMEOUT_SECONDS=900
EOF
}
write_env

# No real credentials or config can be found, even if the fake were bypassed.
export PATH="$TMP/bin:$PATH" HOME="$TMP/home" DEPLOY_ENV="$TMP/deploy.env" FAKE_DIR="$TMP"
export AWS_CONFIG_FILE="$TMP/none" AWS_SHARED_CREDENTIALS_FILE="$TMP/none" AWS_EC2_METADATA_DISABLED=true
unset AWS_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_DEFAULT_PROFILE

# deploy SCRIPT STATE DRY_RUN [ARGS...]: runs a script; output in $TMP/out, aws calls in $TMP/log.
deploy() {
  local script=$1 state=$2 dry=$3
  shift 3
  : >"$TMP/log"
  rm -f "$TMP/listed"
  FAKE_LOG="$TMP/log" FAKE_STATE=$state FAKE_ACCOUNT=${FAKE_ACCOUNT:-$ACCT} DRY_RUN=$dry \
    bash "$DEPLOY/$script" "$@" >"$TMP/out" 2>&1
}
out_has() { grep -Fq -- "$1" "$TMP/out"; }
# A call that changes something, run for real (EC2 --dry-run probes are allowed).
MUTATING='^[a-z0-9]+ (create|put|delete|attach|detach|add|remove|update|terminate|release|authorize|revoke|run|allocate|associate|disassociate|send|tag|start|stop)-'
log_has_no_changes() { ! grep -v -- ' --dry-run' "$TMP/log" | grep -Eq "$MUTATING"; }

# --- 1. Static checks ----------------------------------------------------------------------------
check "the fake aws is the one on PATH" [ "$(command -v aws)" = "$TMP/bin/aws" ]
for f in "$DEPLOY"/*.sh "$DEPLOY"/tests/*.sh; do
  check "bash -n $(basename "$f")" bash -n "$f"
done
check "no script calls aws by absolute path" bash -c "! grep -En '/(usr/)?(local/)?bin/aws' '$DEPLOY'/*.sh"
for f in "$DEPLOY"/iam/*.json; do
  check "valid JSON: iam/$(basename "$f")" python3 -m json.tool "$f" >/dev/null
done
check "IAM JSON has no 12-digit account id" bash -c "! grep -Eq '[0-9]{12}' '$DEPLOY'/iam/*.json"
# shellcheck disable=SC2016
check "app.env.ec2 table names match lib.sh" bash -c '
  for key in PATIENTS_TABLE NOTES_TABLE APPOINTMENTS_TABLE; do
    lib=$(sed -n "s/^readonly $key=//p" "$1/lib.sh" | tr -d "\""); env=$(sed -n "s/^$key=//p" "$1/app.env.ec2")
    [ -n "$lib" ] && [ "$lib" = "$env" ] || exit 1
  done
  [ "$(sed -n "s/^readonly APPOINTMENTS_INDEX=//p" "$1/lib.sh" | tr -d "\"")" = "$(sed -n "s/^APPOINTMENTS_PATIENT_INDEX=//p" "$1/app.env.ec2")" ]' _ "$DEPLOY"
check "app.env.ec2 holds no secret or bucket" bash -c "! grep -Eq '^(DEV_JWT_SECRET|FILES_BUCKET)=' '$DEPLOY/app.env.ec2'"

# --- 2. Identity guard: wrong account, root, wrong user, wrong region all stop before any change --
FAKE_ACCOUNT=$OTHER_ACCT deploy 20-data.sh empty 0
check "wrong account is refused" bash -c "grep -q 'wrong AWS account' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
FAKE_ARN="arn:aws:iam::$ACCT:root" deploy 20-data.sh empty 0
check "root is refused" bash -c "grep -q 'refusing to run as the root user' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
FAKE_ARN="arn:aws:iam::$ACCT:user/someone" deploy 20-data.sh empty 0
check "another IAM user is refused" bash -c "grep -q 'wrong identity' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
write_env eu-west-1
deploy 20-data.sh empty 0
check "another region is refused" bash -c "grep -q 'AWS_REGION must be us-east-1' '$TMP/out' && [ ! -s '$TMP/log' ]"
write_env
DEPLOY_ENV="$TMP/missing.env" deploy 20-data.sh empty 1
check "a missing deploy.env is refused" out_has "missing $TMP/missing.env"

# --- 3. Fresh account, DRY_RUN=1: every create is printed, nothing is changed -------------------
deploy 00-preflight.sh empty 1
check "00-preflight passes" out_has "preflight passed"

deploy 10-network.sh empty 1 300.1.2.3
check "10-network refuses a bad IP" out_has "not an IPv4 address"
deploy 10-network.sh empty 1 203.0.113.9
check "10-network dry run: no change made" log_has_no_changes
for want in "create-security-group" "revoke-security-group-egress" "authorize-security-group-egress" \
  "CidrIp=203.0.113.9/32,Description=owner-ip" "allocate-address" "Key=Project,Value=therabrief"; do
  check "10-network prints $want" out_has "$want"
done

deploy 20-data.sh empty 1
check "20-data dry run: no change made" log_has_no_changes
check "20-data prints 3 create-table" [ "$(grep -c 'create-table' "$TMP/out")" -eq 3 ]
for want in "AttributeName=sk,AttributeType=S" "patient-index" "PAY_PER_REQUEST" "create-bucket" \
  "BlockPublicAcls=true" "AES256" "aws:SecureTransport" "http://localhost:8080" "AbortIncompleteMultipartUpload" \
  "create-secret" "--secret-string file://"; do
  check "20-data prints $want" out_has "$want"
done
check "20-data never shows a secret value on a command line" bash -c "! grep -E 'secret-string [^f]' '$TMP/out'"

deploy 30-ecr.sh empty 1
check "30-ecr dry run: no change made" log_has_no_changes
check "30-ecr prints 4 create-repository" [ "$(grep -c 'create-repository' "$TMP/out")" -eq 4 ]
check "30-ecr makes tags immutable" out_has "IMMUTABLE"

deploy 40-iam.sh empty 1
check "40-iam dry run: no change made" log_has_no_changes
for want in create-role put-role-policy "attach-role-policy" "AmazonSSMManagedInstanceCore" \
  create-instance-profile add-role-to-instance-profile; do
  check "40-iam prints $want" out_has "$want"
done

deploy 50-ec2.sh empty 1
check "50-ec2 dry run: no change made" log_has_no_changes
for want in run-instances "HttpTokens=required" "HttpPutResponseHopLimit=2" "Encrypted=true" \
  "CpuCredits=standard" "al2023-ami-kernel-default-x86_64" associate-address; do
  check "50-ec2 prints $want" out_has "$want"
done

# --- 4. Everything exists, DRY_RUN=1: the scripts are idempotent ---------------------------------
for s in 10-network.sh 20-data.sh 30-ecr.sh 40-iam.sh 50-ec2.sh; do
  if [[ $s == 10-network.sh ]]; then deploy "$s" existing 1 203.0.113.9; else deploy "$s" existing 1; fi
  check "$s re-run: exit 0" grep -q ' done' "$TMP/out"
  check "$s re-run: no change made" log_has_no_changes
  check "$s re-run: creates nothing" bash -c "! grep -Eq 'create-|run-instances|allocate-address|associate-address' '$TMP/out'"
done
deploy 50-ec2.sh existing 1
check "50-ec2 re-run says it will not launch a second one" out_has "not launching a second one"
deploy 10-network.sh existing 1 203.0.113.9
check "10-network re-run: EC2 checks permissions with --dry-run" grep -q 'authorize-security-group-ingress.* --dry-run' "$TMP/log"

deploy set-my-ip.sh existing 1 203.0.113.50
check "set-my-ip replaces the old port-80 rule" bash -c "grep -q 'revoke-security-group-ingress.*sgr-0in80' '$TMP/out' && grep -q 'CidrIp=203.0.113.50/32' '$TMP/out'"
check "set-my-ip dry run: no change made" log_has_no_changes

# --- 5. ssm-deploy ----------------------------------------------------------------------------------
deploy ssm-deploy.sh existing 1 not-a-sha
check "ssm-deploy refuses a short SHA" out_has "usage:"
SHA=$(printf 'a%.0s' {1..40})
deploy ssm-deploy.sh existing 1 "$SHA"
check "ssm-deploy dry run: nothing sent" log_has_no_changes
check "ssm-deploy dry run: payload has the 3 files" \
  bash -c "grep -q 'payload files: docker-compose.yml app.env.ec2 instance-deploy.sh' '$TMP/out'"
# Real mode, still against the fake: checks the command that would reach SSM.
deploy ssm-deploy.sh existing 0 "$SHA"
check "ssm-deploy sends one command" grep -q '^ssm send-command' "$TMP/log"
check "ssm-deploy parameters are valid JSON" python3 -m json.tool "$TMP/params.json" >/dev/null
mkdir -p "$TMP/payload"
python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["commands"][0])' "$TMP/params.json" >"$TMP/command"
sed -E 's/.*echo ([A-Za-z0-9+/=]+) \| base64.*/\1/' "$TMP/command" | base64 -d | tar -xz -C "$TMP/payload"
check "payload docker-compose.yml is the repo's" cmp -s "$REPO/docker-compose.yml" "$TMP/payload/docker-compose.yml"
check "payload app.env.ec2 is the repo's" cmp -s "$DEPLOY/app.env.ec2" "$TMP/payload/app.env.ec2"
check "payload instance-deploy.sh is the repo's" cmp -s "$DEPLOY/instance-deploy.sh" "$TMP/payload/instance-deploy.sh"
check "the SSM command carries the SHA and no account id" \
  bash -c "grep -q 'DEPLOY_SHA=$SHA' '$TMP/command' && ! grep -q '$ACCT' '$TMP/command'"
check "instance-deploy.sh never uses set -x" bash -c "! grep -v '^ *#' '$DEPLOY/instance-deploy.sh' | grep -Eq 'set -[a-z]*x'"

# --- 6. Teardown -----------------------------------------------------------------------------------
deploy 99-teardown.sh existing 0
check "teardown without --yes is a dry run" out_has "DRY RUN finished: nothing was deleted"
check "teardown without --yes: no change made" log_has_no_changes
for want in terminate-instances release-address delete-security-group delete-instance-profile \
  delete-role-policy detach-role-policy delete-role delete-bucket delete-secret "--force-delete-without-recovery"; do
  check "teardown dry run prints $want" out_has "$want"
done
check "teardown dry run prints 4 delete-repository" [ "$(grep -c 'delete-repository' "$TMP/out")" -eq 4 ]
check "teardown dry run prints 3 delete-table" [ "$(grep -c 'delete-table' "$TMP/out")" -eq 3 ]

deploy 99-teardown.sh existing 0 --yes "$OTHER_ACCT"
check "teardown --yes with the wrong account id is refused" \
  bash -c "grep -q -- '--yes must be followed by the account ID' '$TMP/out' && [ ! -s '$TMP/log' ]"
deploy 99-teardown.sh existing 0 --yes
check "teardown --yes without an id is refused" bash -c "grep -q 'usage:' '$TMP/out' && [ ! -s '$TMP/log' ]"
deploy 99-teardown.sh existing 1 --yes "$ACCT"
check "teardown --yes under DRY_RUN=1 stays a dry run" log_has_no_changes

# Real mode against the fake: the deletes run in the planned order.
deploy 99-teardown.sh existing 0 --yes "$ACCT"
order=(terminate-instances release-address delete-security-group remove-role-from-instance-profile
  delete-instance-profile delete-role-policy detach-role-policy "iam delete-role " delete-repository
  delete-objects delete-bucket delete-table delete-secret describe-volumes)
last=0 in_order=1
for op in "${order[@]}"; do
  line=$(grep -nF -- "$op" "$TMP/log" | head -1 | cut -d: -f1)
  if [[ -z $line || $line -le $last ]]; then in_order=0; echo "     order problem at: $op"; fi
  last=${line:-$last}
done
check "teardown --yes deletes in the planned order" [ "$in_order" -eq 1 ]
deploy 99-teardown.sh empty 0
check "teardown on an empty account finds nothing" bash -c "grep -q 'no instances' '$TMP/out' && grep -q 'no bucket' '$TMP/out'"

echo
if (( failures )); then
  echo "$failures test(s) failed"
  exit 1
fi
echo "all deploy tests passed"
