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
# run-instances: keep the user data it was given, so the tests can read what the instance would run.
if [[ "$1 ${2:-}" == "ec2 run-instances" ]]; then
  prev=""
  for arg in "$@"; do [[ $prev == --user-data ]] && cp "${arg#file://}" "$FAKE_DIR/user-data.out"; prev=$arg; done
fi
# put-role-policy: keep the instance role's policy as 40-iam.sh rendered it.
if [[ "$1 ${2:-}" == "iam put-role-policy" && " $* " == *" therabrief-ec2 "* ]]; then
  prev=""
  for arg in "$@"; do [[ $prev == --policy-document ]] && cp "${arg#file://}" "$FAKE_DIR/policy.out"; prev=$arg; done
fi
if [[ " $* " == *" --dry-run "* ]]; then
  echo "An error occurred (DryRunOperation) when calling the operation: Request would have succeeded, but DryRun flag is set." >&2
  exit 254
fi
# create-secret and put-secret-value: keep what was sent, so the tests can read it.
if [[ "$1 ${2:-}" == "secretsmanager create-secret" || "$1 ${2:-}" == "secretsmanager put-secret-value" ]]; then
  prev=""
  for arg in "$@"; do [[ $prev == --secret-string ]] && cp "${arg#file://}" "$FAKE_DIR/secret.out"; prev=$arg; done
fi
missing() { echo "An error occurred ($1) when calling the operation: not found" >&2; exit 254; }
query="" prev="" params=""
for arg in "$@"; do
  [[ $prev == --query ]] && query=$arg
  [[ $prev == --parameters ]] && params=${arg#file://}
  prev=$arg
done
have() { [[ $state == existing || $state == noinstance ]]; }
case "$1 ${2:-}" in
  "--version "*) echo "aws-cli/2.99.0 Python/3.12 Linux/6 exe/x86_64" ;;
  "sts get-caller-identity")
    if [[ $query == Account ]]; then echo "$FAKE_ACCOUNT"
    else printf '%s\t%s\n' "$FAKE_ACCOUNT" "${FAKE_ARN:-arn:aws:iam::$FAKE_ACCOUNT:user/roi}"; fi ;;
  "ec2 describe-vpcs") echo vpc-0fake ;;
  "ec2 describe-subnets") echo subnet-0fake ;;
  "ec2 describe-security-groups") if have; then echo sg-0fake; else echo None; fi ;;
  "ec2 describe-security-group-rules")
    if ! have; then echo ""
    # Inbound: the open port-80 rule (FAKE_OPEN80=no: not there yet), or the owner's old rules to remove.
    elif [[ $query == *'!IsEgress'* && $query == *"=='0.0.0.0/0'"* ]]; then
      if [[ ${FAKE_OPEN80:-yes} == yes ]]; then echo sgr-0open80; fi
    elif [[ $query == *'!IsEgress'* ]]; then echo "sgr-0in80 sgr-0in443"
    elif [[ $query == *'!('* ]]; then echo ""
    else echo sgr-0out443; fi ;;
  "ec2 describe-addresses")
    if ! have; then echo None
    elif [[ $query == *'Addresses[0]'* ]]; then printf 'eipalloc-0fake\t198.51.100.7\teipassoc-0fake\ti-0fake\n'
    else echo eipalloc-0fake; fi ;;
  "ec2 describe-instances") if [[ $state == existing ]]; then echo i-0fake; fi ;;
  "ec2 describe-volumes") if have; then echo vol-0fake; fi ;;
  "dynamodb describe-table")
    have || missing ResourceNotFoundException
    # The notes index: FAKE_INDEX_STATUS (None = no index), ACTIVE once update-table has run.
    if [[ $query == *IndexStatus* ]]; then
      if [[ -f $FAKE_DIR/index-created ]]; then echo ACTIVE; else echo "${FAKE_INDEX_STATUS:-ACTIVE}"; fi
    elif [[ $query == *TableStatus* ]]; then echo ACTIVE
    fi ;;
  "dynamodb update-table") : >"$FAKE_DIR/index-created" ;;
  "s3api head-object") have || missing "Not Found" ;;
  "s3api head-bucket")
    have || { echo "An error occurred (404) when calling the HeadBucket operation: Not Found" >&2; exit 254; } ;;
  "s3api list-object-versions")
    # Dry run counts; a real teardown gets one version the first time, then an empty bucket.
    if [[ $query == length* ]]; then echo 3
    elif [[ ! -f $FAKE_DIR/listed ]]; then : >"$FAKE_DIR/listed"; echo '{"Objects":[{"Key":"pdf/x","VersionId":"null"}],"Quiet":true}'
    else echo '{"Objects":[],"Quiet":true}'; fi ;;
  "secretsmanager describe-secret") have || missing ResourceNotFoundException ;;
  # One name that only contains the prefix: the teardown must leave it alone.
  "transcribe list-transcription-jobs") if have; then printf 'therabrief-job1\ttherabrief-job2\tother-therabrief-job\n'; fi ;;
  "iam get-role") have || missing NoSuchEntity ;;
  "iam get-instance-profile") if have; then echo therabrief-ec2; else missing NoSuchEntity; fi ;;
  "iam get-open-id-connect-provider")
    have || missing NoSuchEntity
    case $query in
      *Tags*) echo "${FAKE_OIDC_TAG:-therabrief}" ;;
      *ClientIDList*) echo "${FAKE_OIDC_CLIENTS:-sts.amazonaws.com}" ;;
    esac ;;
  "iam list-role-policies")
    if [[ " $* " == *" therabrief-github-deploy "* ]]; then echo therabrief-github-deploy; else echo therabrief-ec2-app; fi ;;
  "iam list-attached-role-policies")
    if [[ " $* " == *" therabrief-github-deploy "* ]]; then echo None; else echo arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore; fi ;;
  "secretsmanager get-secret-value")
    # The db secret (26-db-secret.sh): FAKE_DB_SECRET, or not there at all (the default, as before 26 runs).
    if [[ " $* " == *" therabrief/dev/db-secrets "* ]]; then
      if [[ ${FAKE_DB_SECRET:-missing} == missing ]]; then
        echo "An error occurred (ResourceNotFoundException): arn:aws:secretsmanager:us-east-1:$FAKE_ACCOUNT:secret:x" >&2; exit 254
      fi
      printf '%s\n' "$FAKE_DB_SECRET"
    elif [[ " $* " != *" therabrief/dev/app-secrets "* ]]; then echo "$FAKE_SECRET"
    elif [[ $FAKE_APP_SECRET == missing ]]; then
      # Real AccessDenied messages hold the account ID: the script must not pass them on.
      echo "An error occurred (AccessDeniedException): arn:aws:sts::$FAKE_ACCOUNT:assumed-role/x" >&2; exit 254
    else printf '%s\n' "$FAKE_APP_SECRET"; fi ;;
  "ssm send-command") cp "$params" "$FAKE_DIR/params.json"; echo cmd-0fake ;;
  "ssm get-command-invocation")
    case $query in Status) echo Success ;; StandardOutputContent) echo "deployed" ;; *) echo "" ;; esac ;;
  *) : ;;
esac
FAKE
# Fake docker: logs its arguments. For instance-deploy.sh it plays Compose in the current folder:
# the release's tag is IMAGE_TAG from the environment (a build) or from ./.env (up, exec). The deploy
# check fails while that tag is FAKE_BAD_TAG (or "all"); ai's /ready answers FAKE_READY_ANSWER (default 503;
# 404, or no answer: TimeoutError, ConnectionRefusedError) while the tag is FAKE_READY_BAD_TAG; the build fails
# when FAKE_BUILD_FAIL=1; `image inspect` finds the images whose tag is listed in FAKE_PRESENT (a SHA, or
# "local" for the db image).
cat >"$TMP/bin/docker" <<'FAKE'
#!/usr/bin/env bash
tag=${IMAGE_TAG:-$(sed -n 's/^IMAGE_TAG=//p' .env 2>/dev/null)}
args="$*"
printf 'docker %s [tag=%s]\n' "${args//$'\n'/ }" "$tag" >>"$FAKE_LOG"
bad=${FAKE_BAD_TAG:-none}
case "$1 ${2:-}" in
  "compose exec")
    if [[ " $* " == *" auth.py "* ]]; then echo "$FAKE_TOKEN"
    # The Cognito deploy check: each container's environment, then the 401 answers, then the key itself.
    elif [[ ${!#} == env ]]; then
      [[ ${FAKE_ENV_FAIL:-} != "$4" ]] || exit 1
      echo "AUTH_MODE=cognito"
      if [[ $4 == records || $4 == "${FAKE_KEY_LEAK:-none}" ]]; then echo "COGNITO_SECRET_ACCESS_KEY=$FAKE_COGNITO_SECRET"; fi
    elif [[ "$*" == *" cognito_check.py" ]]; then
      if [[ $tag == "${FAKE_COGNITO_BAD_TAG:-none}" ]]; then echo "cognito: admin_get_user: AccessDeniedException"; exit 1; fi
      echo "cognito: key and pool ok"
    elif [[ "$*" == *" 401" ]]; then
      if [[ $tag == "${FAKE_OPEN_TAG:-none}" ]]; then echo "http://records:8002/patients 200"; exit 1; fi
      echo "http://records:8002/patients 401"
    elif [[ " $* " == *"/ready "* ]]; then
      if [[ $tag == "${FAKE_READY_BAD_TAG:-none}" ]]; then echo "http://ai:8003/ready ${FAKE_READY_ANSWER:-503}"; exit 1; fi
      echo "http://ai:8003/ready 200"
    elif [[ $bad == all || $tag == "$bad" ]]; then echo "http://records:8002/patients 500"; exit 1
    else printf 'http://records:8002/patients 200\nhttp://appointments:8001/slots 200\n'; fi ;;
  "compose build")
    printf 'build arg DEPLOY_SHA=%s\n' "${DEPLOY_SHA:-}" >>"$FAKE_LOG"
    printf 'build profiles=%s db_env=%s ai_db_env=%s\n' "${COMPOSE_PROFILES:-}" "${DB_ENV_FILE:-}" "${AI_DB_ENV_FILE:-}" >>"$FAKE_LOG"
    [[ ${FAKE_BUILD_FAIL:-0} != 1 ]] || { echo "fake build error" >&2; exit 1; } ;;
  "image inspect") image=${!#}; [[ " ${FAKE_PRESENT:-} " == *" ${image##*:} "* ]] || exit 1 ;;
  "image ls") [[ -z ${FAKE_IMAGES:-} ]] || printf '%s\n' "$FAKE_IMAGES" ;;
esac
FAKE
# Fake git and df for instance-deploy.sh only (in their own folder: other scripts use the real git).
# Fake git logs its arguments. The remote has the commits in FAKE_GIT_COMMITS;
# those in FAKE_GIT_OFF_BRANCH are not on the allowed branch. Fetch fails when FAKE_GIT_FETCH_FAIL=1.
# Checkout copies the repository's docker-compose.yml and deploy/app.env.ec2 into the folder;
# FAKE_GIT_HEAD makes HEAD point somewhere else afterwards; FAKE_RAG_STORE sets the release's RAG_STORE;
# FAKE_DROP_KEY leaves that key out of the release's app.env.ec2. FAKE_AUTH_MODE sets its AUTH_MODE, with a made-up
# pool; without it the release has the dev login, and with "committed" it has the file's own login settings.
mkdir -p "$TMP/instbin"
cat >"$TMP/instbin/git" <<'FAKE'
#!/usr/bin/env bash
printf 'git %s\n' "$*" >>"$FAKE_LOG"
dir=.
if [[ $1 == -C ]]; then dir=$2; shift 2; fi
case $1 in
  init) mkdir -p "${!#}/.git" ;;
  fetch) [[ ${FAKE_GIT_FETCH_FAIL:-0} != 1 ]] || { echo "fatal: unable to access the remote" >&2; exit 128; } ;;
  cat-file) [[ " ${FAKE_GIT_COMMITS:-} " == *" ${3%%^*} "* ]] ;;
  merge-base) [[ " ${FAKE_GIT_OFF_BRANCH:-} " != *" $3 "* ]] ;;
  checkout)
    mkdir -p "$dir/deploy"
    cp "$FAKE_REPO/docker-compose.yml" "$dir/"
    cp "$FAKE_REPO/deploy/app.env.ec2" "$dir/deploy/"
    if [[ -n ${FAKE_RAG_STORE:-} ]]; then sed -i "s/^RAG_STORE=.*/RAG_STORE=$FAKE_RAG_STORE/" "$dir/deploy/app.env.ec2"; fi
    if [[ -z ${FAKE_AUTH_MODE:-} ]]; then
      sed -i -e "s/^AUTH_MODE=.*/AUTH_MODE=dev/" -e "s/^AUTH_ISSUER=.*/AUTH_ISSUER=therabrief-dev/" \
        -e "s/^AUTH_AUDIENCE=.*/AUTH_AUDIENCE=therabrief-dev/" "$dir/deploy/app.env.ec2"
    elif [[ $FAKE_AUTH_MODE != committed ]]; then
      sed -i -e "s/^AUTH_MODE=.*/AUTH_MODE=$FAKE_AUTH_MODE/" -e "s#^AUTH_ISSUER=.*#AUTH_ISSUER=${FAKE_ISSUER:-https://cognito-idp.us-east-1.amazonaws.com/us-east-1_FAKE}#" \
        -e "s/^AUTH_AUDIENCE=.*/AUTH_AUDIENCE=${FAKE_AUDIENCE:-fakeclientid0000000000001}/" "$dir/deploy/app.env.ec2"
    fi
    if [[ -n ${FAKE_DROP_KEY:-} ]]; then sed -i "/^$FAKE_DROP_KEY=/d" "$dir/deploy/app.env.ec2"; fi
    echo "${!#}" >"$dir/.git/fake-head" ;;
  rev-parse) echo "${FAKE_GIT_HEAD:-$(cat "$dir/.git/fake-head")}" ;;
esac
FAKE
# Fake df: the instance's free disk is FAKE_FREE_GB (default plenty).
# shellcheck disable=SC2016 # $FAKE_FREE_GB belongs to the generated fake
printf '#!/usr/bin/env bash\nprintf "Filesystem 1G-blocks Used Available Capacity Mounted on\\n/dev/fake 30G 10G %%sG 34%%%% /\\n" "${FAKE_FREE_GB:-20}"\n' >"$TMP/instbin/df"
# shellcheck disable=SC2016 # $* and $FAKE_LOG belong to the generated fake, not to this script
printf '#!/usr/bin/env bash\nprintf "session-manager-plugin %%s\\n" "$*" >>"$FAKE_LOG"\n' >"$TMP/bin/session-manager-plugin"
printf '#!/usr/bin/env bash\necho "curl must not be called" >&2\nexit 1\n' >"$TMP/bin/curl"
chmod +x "$TMP/bin/"* "$TMP/instbin/"*

# Dummy settings. A real deploy/deploy.env, if any, is never read.
write_env() {
  cat >"$TMP/deploy.env" <<EOF
EXPECTED_ACCOUNT_ID=$ACCT
EXPECTED_USER_ARN_SUFFIX=:user/roi
AWS_REGION=${1:-us-east-1}
INSTANCE_TYPE=t3.xlarge
VOLUME_GB=30
SWAP_MB=2048
COMPOSE_VERSION=2.20.0
COMPOSE_SHA256=$(printf '%064d' 0)
BUILDX_VERSION=0.0.1
BUILDX_SHA256=$(printf '%064d' 1)
DEPLOY_WAIT_SECONDS=180
DEPLOY_CHECK_TIMEOUT_SECONDS=10
SSM_DEPLOY_TIMEOUT_SECONDS=1200
REPO_URL=https://github.com/example/repo.git
DEPLOY_BRANCH=main
MIN_FREE_DISK_GB=5
BUILD_CACHE_KEEP_GB=3
# Made-up model IDs: no real one is chosen in the repo.
BEDROCK_CHAT_MODEL_ID=test.chat-model-v1:0
BEDROCK_EMBEDDING_MODEL_ID=test.embed-model-v1:0
EOF
}
write_env

# No real credentials or config can be found, even if the fake were bypassed.
export PATH="$TMP/bin:$PATH" HOME="$TMP/home" DEPLOY_ENV="$TMP/deploy.env" FAKE_DIR="$TMP"
export AWS_CONFIG_FILE="$TMP/none" AWS_SHARED_CREDENTIALS_FILE="$TMP/none" AWS_EC2_METADATA_DISABLED=true
unset AWS_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_DEFAULT_PROFILE
# The same results inside GitHub Actions and on a laptop: each test sets these itself.
unset GITHUB_ACTIONS GITHUB_OUTPUT GITHUB_REF CD_ENABLED DEPLOY_ROLE_ARN DEPLOY_REGION INPUT_SHA DRY_RUN
# Values the tests look for in the output: they must never show up there.
FAKE_SECRET="fake-dev-jwt-secret-$(printf 'q%.0s' {1..24})"
export FAKE_SECRET FAKE_TOKEN="fake-deploy-check-token-zz"
# The app secret (25-app-secret.sh). Dummy keys in the Langfuse shape.
FAKE_PK="pk-lf-fake-public-0000" FAKE_SK="sk-lf-fake-secret-1111"
FAKE_SERVICE_SECRET="fake-service-secret-$(printf 'z%.0s' {1..24})"
FAKE_HANDBOOK_SECRET="fake-handbook-secret-$(printf 'y%.0s' {1..24})"
# app_json SUMMARY_SECRET PUBLIC_KEY SECRET_KEY: the handbook secret is the fixed fake above.
app_json() { printf '{"SUMMARY_SERVICE_SECRET":"%s","HANDBOOK_SERVICE_SECRET":"%s","LANGFUSE_PUBLIC_KEY":"%s","LANGFUSE_SECRET_KEY":"%s"}' "$1" "$FAKE_HANDBOOK_SECRET" "$2" "$3"; }
FAKE_APP_SECRET=$(app_json "$FAKE_SERVICE_SECRET" "$FAKE_PK" "$FAKE_SK")
export FAKE_APP_SECRET
# The db secret (26-db-secret.sh, decision 57): its own secret, read only when the release says RAG_STORE=postgres.
FAKE_AI_DB_PASSWORD="fake-ai-db-password-$(printf 'x%.0s' {1..44})"
FAKE_PG_PASSWORD="fake-pg-admin-password-$(printf 'w%.0s' {1..41})"
FAKE_HASH_KEY="fake-rag-hash-key-$(printf 'v%.0s' {1..46})"
# db_json [SKIP_KEY] [BAD_KEY BAD_JSON_VALUE]: the db secret; one key left out, or given another JSON value.
db_json() {
  python3 - "$FAKE_AI_DB_PASSWORD" "$FAKE_PG_PASSWORD" "$FAKE_HASH_KEY" "${1:-}" "${2:-}" "${3:-}" <<'PY'
import json, sys
d = dict(AI_DB_PASSWORD=sys.argv[1], POSTGRES_PASSWORD=sys.argv[2], RAG_HASH_KEY=sys.argv[3])
d.pop(sys.argv[4], None)
if sys.argv[5]:
    d[sys.argv[5]] = json.loads(sys.argv[6])
print(json.dumps(d))
PY
}
FAKE_DB_SECRET_OK=$(db_json)

# deploy SCRIPT STATE DRY_RUN [ARGS...]: runs a script; output in $TMP/out, aws calls in $TMP/log.
# DRY_RUN "unset" runs the script with no DRY_RUN in its environment, to test the default.
deploy() {
  local script=$1 state=$2 dry=$3
  shift 3
  local -a dry_env=("DRY_RUN=$dry")
  [[ $dry == unset ]] && dry_env=()
  : >"$TMP/log"
  rm -f "$TMP/listed" "$TMP/index-created" "$TMP/secret.out"
  env -u DRY_RUN FAKE_LOG="$TMP/log" FAKE_STATE="$state" FAKE_ACCOUNT="${FAKE_ACCOUNT:-$ACCT}" "${dry_env[@]}" \
    bash "$DEPLOY/$script" "$@" >"$TMP/out" 2>&1
}
out_has() { grep -Fq -- "$1" "$TMP/out"; }
# A call that changes something, run for real (EC2 --dry-run probes are allowed).
MUTATING='^[a-z0-9]+ (create|put|delete|attach|detach|add|remove|update|terminate|release|authorize|revoke|run|allocate|associate|disassociate|send|tag|start|stop)-'
# Process substitution, not a pipe: with pipefail, grep -q exiting early could fail the pipe (SC2337).
log_has_no_changes() { ! grep -Eq "$MUTATING" < <(grep -v -- ' --dry-run' "$TMP/log"); }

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
# shellcheck disable=SC2016
check "app.env.ec2 and .env.example name the assistant actions table, the one in lib.sh" bash -c '
  lib=$(sed -n "s/^readonly ACTIONS_TABLE=//p" "$1/lib.sh" | tr -d "\""); [ "$lib" = therabrief-assistant-actions ] &&
  [ "$(sed -n "s/^ASSISTANT_ACTIONS_TABLE=//p" "$1/app.env.ec2")" = "$lib" ] &&
  grep -q "^ASSISTANT_ACTIONS_TABLE=." "$1/../.env.example"' _ "$DEPLOY"
check "app.env.ec2 holds no secret or bucket" bash -c "! grep -Eq '^(DEV_JWT_SECRET|FILES_BUCKET|SUMMARY_SERVICE_SECRET|LANGFUSE_PUBLIC_KEY|LANGFUSE_SECRET_KEY)=' '$DEPLOY/app.env.ec2'"

# M7: the recording flow's settings, on the instance and in the Compose example.
for line in "AI_URL=http://ai:8003" "PROCESSING_INDEX=processing-index" "BEDROCK_CHAT_MODEL_ID=us.anthropic.claude-haiku-5-5" \
  "TRANSCRIBE_JOB_PREFIX=therabrief-" "LANGFUSE_HOST=https://us.cloud.langfuse.com" "LANGFUSE_LOG_CONTENT=true"; do
  check "app.env.ec2 sets $line" grep -qx "$line" "$DEPLOY/app.env.ec2"
  check ".env.example sets $line" grep -qx "$line" "$REPO/.env.example"
done
for key in DOWNLOAD_URL_TTL_SECONDS POLL_INTERVAL_SECONDS TRANSCRIBE_LANGUAGE_CODE TRANSCRIBE_MAX_SPEAKERS \
  TRANSCRIBE_TIMEOUT_MINUTES SUMMARY_TIMEOUT_SECONDS SUMMARY_MAX_TRIES SUMMARY_LEASE_SECONDS BEDROCK_TIMEOUT_SECONDS \
  SUMMARY_MAX_TOKENS SUMMARY_TEMPERATURE SUMMARY_MAX_TRANSCRIPT_CHARS; do
  check "app.env.ec2 and .env.example set $key" bash -c "
    grep -Eq '^$key=.+' '$DEPLOY/app.env.ec2' && grep -Eq '^$key=.+' '$REPO/.env.example'"
done
for key in SUMMARY_SERVICE_SECRET LANGFUSE_PUBLIC_KEY LANGFUSE_SECRET_KEY; do
  check ".env.example names $key and leaves it empty" grep -qx "$key=" "$REPO/.env.example"
done
# M5: what the brief needs in the containers.
for line in "BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0" "RECORDS_URL=http://records:8002" \
  "APPOINTMENTS_URL=http://appointments:8001"; do
  check "app.env.ec2 sets $line" grep -qx "$line" "$DEPLOY/app.env.ec2"
  check ".env.example sets $line" grep -qx "$line" "$REPO/.env.example"
done
check "app.env.ec2 sets RAG_STORE=postgres" grep -qx "RAG_STORE=postgres" "$DEPLOY/app.env.ec2"
check ".env.example sets RAG_STORE=memory" grep -qx "RAG_STORE=memory" "$REPO/.env.example"
# Decision 52: ai-service refuses to start without RAG_STORE, so the instance's file has it exactly once.
# shellcheck disable=SC2016
check "app.env.ec2 has exactly one RAG_STORE=postgres line and no other RAG_STORE" bash -c '
  [ "$(grep -c "^RAG_STORE=" "$1/app.env.ec2")" = 1 ] && [ "$(grep -cx "RAG_STORE=postgres" "$1/app.env.ec2")" = 1 ]' _ "$DEPLOY"
# So each container, the frontend (AI_URL) and ai included, receives every line of the env file.
# shellcheck disable=SC2016 # the ${...} is the literal line in the Compose file
# (ai and records list it first, then an env file of their own: decision 57, docs/cognito-plan.md PR 6.)
check "docker-compose.yml hands the env file to all 4 containers" bash -c '
  [ "$(grep -cxF "    env_file: \${APP_ENV_FILE:-.env}" "$1")" -eq 2 ] &&
  sed -nE "/^  records:/,/^  [a-z0-9_-]+:$/p" "$1" | grep -A1 -xF "    env_file:" | grep -qxF "      - \${APP_ENV_FILE:-.env}" &&
  sed -nE "/^  ai:/,/^  [a-z0-9_-]+:$/p" "$1" | grep -A1 -xF "    env_file:" | grep -qxF "      - \${APP_ENV_FILE:-.env}"' _ "$REPO/docker-compose.yml"
check "the ai image gets the clinic handbook" bash -c "
  grep -qx 'COPY handbook ./handbook' '$REPO/services/ai-service/Dockerfile' &&
  ! grep -Eq 'handbook|\\.md' '$REPO/services/ai-service/.dockerignore'"
check "lib.sh names the notes index that app.env.ec2 uses" grep -qx 'readonly NOTES_INDEX="processing-index"' "$DEPLOY/lib.sh"

# json_check FILE EXPR: a Python expression over the policy `d`, its statements `st` and all `actions`.
json_check() {
  python3 - "$1" "$2" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
st = d["Statement"]
def listify(x): return x if isinstance(x, list) else [x]
actions = [a for s in st for a in listify(s["Action"])]
sys.exit(0 if eval("(" + sys.argv[2] + ")") else 1)
PY
}
TRUST="$DEPLOY/iam/github-trust.json"
GH_POLICY="$DEPLOY/iam/github-deploy-policy.json"
check "github trust: only AssumeRoleWithWebIdentity from the GitHub OIDC provider" json_check "$TRUST" \
  'len(st) == 1 and st[0]["Effect"] == "Allow" and actions == ["sts:AssumeRoleWithWebIdentity"]
   and st[0]["Principal"] == {"Federated": "arn:aws:iam::ACCT:oidc-provider/token.actions.githubusercontent.com"}'
check "github trust: sub is exactly this repo's main branch" json_check "$TRUST" \
  'st[0]["Condition"]["StringEquals"]["token.actions.githubusercontent.com:sub"] == "repo:RoiAzrai@117102958/mid-project@1478361317:ref:refs/heads/main"'
check "github trust: sub carries the numeric owner and repo IDs, no wildcard" json_check "$TRUST" \
  'bool(__import__("re").fullmatch(r"repo:RoiAzrai@[0-9]+/mid-project@[0-9]+:ref:refs/heads/main", st[0]["Condition"]["StringEquals"]["token.actions.githubusercontent.com:sub"]))'
check "github trust: StringEquals only, never StringLike" json_check "$TRUST" 'list(st[0]["Condition"]) == ["StringEquals"]'
check "github trust: the audience is sts.amazonaws.com" json_check "$TRUST" \
  'st[0]["Condition"]["StringEquals"]["token.actions.githubusercontent.com:aud"] == "sts.amazonaws.com"'
check "github trust: no wildcard" bash -c "! grep -Fq '*' '$TRUST'"
check "github policy: Allow statements only" json_check "$GH_POLICY" 'all(s["Effect"] == "Allow" for s in st)'
check "github policy: no wildcard action" json_check "$GH_POLICY" 'all(a != "*" and not a.endswith("*") for a in actions)'
check "github policy: no IAM, STS, Secrets Manager, S3, DynamoDB or SSM sessions" json_check "$GH_POLICY" \
  'not any(a.split(":")[0] in ("iam", "sts", "secretsmanager", "s3", "dynamodb") for a in actions)
   and not any(a.startswith("ssm:") and "Session" in a for a in actions)'
check "github policy: SendCommand only on the tagged instance with AWS-RunShellScript" json_check "$GH_POLICY" \
  '[(listify(s["Resource"]), s.get("Condition")) for s in st if "ssm:SendCommand" in listify(s["Action"])] == [
     (["arn:aws:ec2:us-east-1:ACCT:instance/*"], {"StringEquals": {"ssm:resourceTag/Project": "therabrief"}}),
     (["arn:aws:ssm:us-east-1::document/AWS-RunShellScript"], None)]
   and all(listify(s["Action"]) == ["ssm:SendCommand"] for s in st if "ssm:SendCommand" in listify(s["Action"]))'
check "github policy: resource * only for the 2 calls that need it, in us-east-1" json_check "$GH_POLICY" \
  'all(sorted(listify(s["Action"])) == ["ec2:DescribeInstances", "ssm:GetCommandInvocation"]
       and s["Condition"] == {"StringEquals": {"aws:RequestedRegion": "us-east-1"}}
       for s in st if "*" in listify(s["Resource"]))'
check "github policy: only ec2:DescribeInstances, ssm:SendCommand and ssm:GetCommandInvocation" json_check "$GH_POLICY" \
  'sorted(set(actions)) == ["ec2:DescribeInstances", "ssm:GetCommandInvocation", "ssm:SendCommand"]'
for f in "$DEPLOY"/iam/*.json; do
  check "no ecr: action in any IAM policy file: iam/$(basename "$f")" bash -c "! grep -Eiq '\"ecr:|arn:aws:ecr|\\<ecr\\>' '$f'"
done
# shellcheck disable=SC2016
check "deploy.ci.env settings match deploy.env.example" bash -c '
  for key in DEPLOY_WAIT_SECONDS DEPLOY_CHECK_TIMEOUT_SECONDS SSM_DEPLOY_TIMEOUT_SECONDS REPO_URL DEPLOY_BRANCH \
    MIN_FREE_DISK_GB BUILD_CACHE_KEEP_GB; do
    a=$(sed -n "s/^$key=//p" "$1/deploy.ci.env"); b=$(sed -n "s/^$key=//p" "$1/deploy.env.example")
    [ -n "$a" ] && [ "$a" = "$b" ] || exit 1
  done' _ "$DEPLOY"
check "deploy.ci.env deploys main only" grep -qx 'DEPLOY_BRANCH=main' "$DEPLOY/deploy.ci.env"
check "docker-compose.yml names its images without a registry" bash -c "
  [ \"\$(grep -cE '^    image: (records|appointments|ai|frontend|proxy):\\\$\\{IMAGE_TAG:-local\\}$' '$REPO/docker-compose.yml')\" -eq 5 ] &&
  ! grep -q 'ECR_REGISTRY' '$REPO/docker-compose.yml' && ! grep -q 'ECR_REGISTRY' '$REPO/.env.example'"
# HTTPS (the proxy). Only Caddy is published; the frontend is reached through it; the certificate survives deploys.
C="$REPO/docker-compose.yml"
check "compose publishes only the proxy, on 80 and 443" bash -c "
  [ \"\$(grep -c '^    ports:' '$C')\" -eq 1 ] && grep -qx '    ports: \\[\"80:80\", \"443:443\"\\]' '$C' && ! grep -q '80:3000' '$C'"
check "compose: the frontend is exposed to the proxy only" grep -qxF '    expose: ["3000"]' "$C"
check "compose: the proxy gets no env file (no secrets)" bash -c "
  sed -n '/^  proxy:/,/^volumes:/p' '$C' | grep -q . && ! sed -n '/^  proxy:/,/^volumes:/p' '$C' | grep -q 'env_file'"
check "compose: the certificate lives on named volumes" bash -c "
  grep -qx '      - caddy_data:/data' '$C' && grep -qx '      - caddy_config:/config' '$C' &&
  grep -qx '  caddy_data:' '$C' && grep -qx '  caddy_config:' '$C'"
check "compose: the proxy builds deploy/caddy and the CA defaults to production" bash -c "
  grep -qx '    build: ./deploy/caddy' '$C' && grep -q 'ACME_CA: .*acme-v02.api.letsencrypt.org/directory' '$C' && ! grep -q 'ACME_CA: .*acme-staging' '$C'"
check "deploy/caddy/Dockerfile is FROM caddy:2" grep -qx 'FROM caddy:2' "$DEPLOY/caddy/Dockerfile"
check "Caddyfile: domain and CA from the environment, nothing hardcoded" bash -c "
  grep -q '{\$SITE_DOMAIN}' '$DEPLOY/caddy/Caddyfile' && grep -q 'acme_ca {\$ACME_CA}' '$DEPLOY/caddy/Caddyfile' &&
  ! grep -qE 'oz-ai\\.click|letsencrypt' '$DEPLOY/caddy/Caddyfile'"
check "Caddyfile: port 80 only redirects to https" bash -c "
  sed -n '/^:80 {/,/^}/p' '$DEPLOY/caddy/Caddyfile' | grep -q 'redir https://{\$SITE_DOMAIN}{uri}' &&
  ! sed -n '/^:80 {/,/^}/p' '$DEPLOY/caddy/Caddyfile' | grep -q reverse_proxy"
check "Caddyfile: https goes to the frontend; no HSTS" bash -c "
  grep -q 'reverse_proxy frontend:3000' '$DEPLOY/caddy/Caddyfile' && ! grep -qi 'strict-transport' '$DEPLOY/caddy/Caddyfile'"
check "app.env.ec2: Secure cookie, domain, production CA" bash -c "
  grep -qx 'COOKIE_SECURE=true' '$DEPLOY/app.env.ec2' && grep -qx 'SITE_DOMAIN=therabrief.oz-ai.click' '$DEPLOY/app.env.ec2' &&
  grep -qx 'ACME_CA=https://acme-v02.api.letsencrypt.org/directory' '$DEPLOY/app.env.ec2'"
check ".env.example sets COOKIE_SECURE=true, SITE_DOMAIN and the production ACME_CA" bash -c "
  grep -qx 'COOKIE_SECURE=true' '$REPO/.env.example' && grep -q '^SITE_DOMAIN=.' '$REPO/.env.example' &&
  grep -qx 'ACME_CA=https://acme-v02.api.letsencrypt.org/directory' '$REPO/.env.example'"
check "the local make-env.sh stays on COOKIE_SECURE=false for localhost" grep -q 'echo "COOKIE_SECURE=false"' "$REPO/scripts/local/make-env.sh"
# `docker compose config` only reads the files (no daemon, no network, no build). Skipped without a real docker.
REAL_PATH=${PATH#"$TMP/bin:"}
if PATH=$REAL_PATH docker compose version >/dev/null 2>&1; then
  check "docker compose config accepts the compose file with the proxy" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example docker compose config >'$TMP/compose.out' 2>&1 &&
    grep -q 'published: \"443\"' '$TMP/compose.out' && ! grep -q 'published: \"3000\"' '$TMP/compose.out'"
else
  echo "skip - docker compose config: no real docker here"
fi
# --- Stage D, PR 1 (decision 56): the Postgres container exists in the Compose file but is off by default ---
# The data volume `pgdata` must never be deleted by a script: nothing under deploy/ may run a command that
# removes volumes. This file is left out, because it names the patterns.
# Backslash line continuations are joined first, so a command split over two lines is still one command.
# Usage: banned_volume_commands PATH...   (files, or folders searched recursively; a file named
# test_dry_run.sh is skipped). Prints "file: line" for every hit.
banned_volume_commands() {
  local f
  while IFS= read -r f; do
    sed ':a;/\\$/{N;s/\\\n/ /;ta}' "$f" |
      grep -E -H --label="$f" -e '(^|[^[:alnum:]_-])down([[:space:]]+[^;|&]*)?[[:space:]]+(-[A-Za-z]*v|--volumes)' \
        -e 'volume[[:space:]]+(prune|rm|remove)([[:space:]]|$)' \
        -e 'system[[:space:]]+prune[^;|&]*--volumes' || true
  done < <(find "$@" -type f ! -name test_dry_run.sh)
}
check "no script, compose file or workflow removes volumes (down -v/--volumes, volume prune/rm/remove, system prune --volumes)" \
  bash -c "$(declare -f banned_volume_commands); [ -z \"\$(banned_volume_commands '$DEPLOY' '$REPO/docker-compose.yml' '$REPO/.github/workflows')\" ]"
# Every variant must be caught: each planted line, alone in its own file, is found. Clean lines are not.
mkdir -p "$TMP/ban"
ban_case() { # NAME LINE... : the lines go into one file; prints the number of hits
  printf '%s\n' "${@:2}" >"$TMP/ban/$1.sh"
  banned_volume_commands "$TMP/ban/$1.sh" | wc -l
}
ban_catches() { [ "$(ban_case "$@")" -ge 1 ]; }
ban_ignores() { [ "$(ban_case "$@")" -eq 0 ]; }
check "ban catches: docker compose down -v" ban_catches p1 'docker compose down -v'
check "ban catches: docker-compose down --volumes" ban_catches p2 'docker-compose down --volumes'
check "ban catches: down --volumes=true" ban_catches p3 'docker compose down --volumes=true'
check "ban catches: down --rmi all -v (flag not first)" ban_catches p4 'docker compose down --rmi all -v'
check "ban catches: down -t 5 -v" ban_catches p5 'docker compose down -t 5 -v'
check "ban catches: combined flags -fv and -vf" bash -c "$(declare -f banned_volume_commands ban_case ban_catches); TMP='$TMP'; ban_catches p6 'docker compose down -fv' && ban_catches p7 'docker compose down -vf'"
check "ban catches: docker volume prune" ban_catches p8 'docker volume prune -f'
check "ban catches: docker volume rm" ban_catches p9 'docker volume rm therabrief_pgdata'
check "ban catches: docker volume remove (the alias)" ban_catches p10 'docker volume remove therabrief_pgdata'
check "ban catches: docker system prune --volumes (also with -a first)" ban_catches p11 'docker system prune -af --volumes'
bs=$'\\'  # one backslash, written so shellcheck does not read a quote escape (SC1003)
check "ban catches: a command split by a backslash continuation" ban_catches p12 "docker compose down $bs" "  --rmi all $bs" '  -v'
check "ban catches: a continuation line inside a YAML or shell block" ban_catches p13 "run: docker compose $bs" '  down --volumes'
check "ban ignores: down --remove-orphans, image prune, teardown, a flag with v inside a word" \
  ban_ignores n1 'docker compose down --remove-orphans' 'docker image prune -f' 'bash 99-teardown.sh --yes' 'docker compose up --wait' 'docker volume ls'
check "ban scans compose and workflow files too (a planted line there is found)" bash -c "
  $(declare -f banned_volume_commands); mkdir -p '$TMP/ban/wf'; echo '      - run: docker compose down -v' >'$TMP/ban/wf/cd.yaml'
  [ -n \"\$(banned_volume_commands '$TMP/ban/wf')\" ]"
# The db service, read as text (no daemon needed).
db_block() { sed -nE '/^  db:/,/^  [a-z0-9_-]+:$/p' "$C"; }
check "compose: db is in the rag-db profile only" bash -c "
  $(declare -f db_block); C='$C'; db_block | grep -qx '    profiles: \\[\"rag-db\"\\]'"
check "compose: db keeps its data on the named volume pgdata" bash -c "
  $(declare -f db_block); C='$C'; db_block | grep -qx '      - pgdata:/var/lib/postgresql/data' && grep -qx '  pgdata:' '$C'"
check "compose: db is only on the internal network data" bash -c "
  $(declare -f db_block); C='$C'; db_block | grep -qx '      - data' &&
  ! db_block | grep -qx '      - default' && grep -A1 -x '  data:' '$C' | grep -qx '    internal: true'"
check "compose: db publishes no port" bash -c "
  $(declare -f db_block); C='$C'; ! db_block | grep -Eq '^    ports:|published'"
check "compose: db gets its password from its own env file, not from app.env" bash -c "
  $(declare -f db_block); C='$C'; db_block | grep -qxF '    env_file: \${DB_ENV_FILE:-.env.db}' && ! db_block | grep -q APP_ENV_FILE"
check "compose: db has a memory limit and the small-server settings" bash -c "
  $(declare -f db_block); C='$C'; db_block | grep -Eq '^    mem_limit: (768m|1g)$' &&
  db_block | grep -q 'shared_buffers=128MB' && db_block | grep -q 'max_connections=20'"
# The healthcheck: over TCP (the temporary init server listens on the unix socket only, so it must not count),
# and a real query against the app database as the superuser, with the password from the container's own
# environment (never on the command line).
hc_line() { db_block | grep -E '^      test: '; }
check "compose: db healthcheck connects over TCP (-h 127.0.0.1), not the socket" bash -c "
  $(declare -f db_block hc_line); C='$C'; hc_line | grep -q -- '-h 127.0.0.1' && ! hc_line | grep -q 'pg_isready'"
check "compose: db healthcheck runs select 1 against the app database, not only pg_isready" bash -c "
  $(declare -f db_block hc_line); C='$C'; hc_line | grep -q 'psql' && hc_line | grep -qF -- '-d \\\"\$\$AI_DB_NAME\\\"' && hc_line | grep -q 'select 1'"
check "compose: db healthcheck takes the password from the environment, never the command line" bash -c "
  $(declare -f db_block hc_line); C='$C'; hc_line | grep -qF 'PGPASSWORD=\\\"\$\$POSTGRES_PASSWORD\\\"' &&
  ! hc_line | grep -Eq -- ' -W|--password|postgres(ql)?://|change-me'"
check "compose: the db image has its own stable tag (not the release SHA), so it is not recreated every deploy" bash -c "
  $(declare -f db_block); C='$C'; db_block | grep -qxF '    image: therabrief-db:\${DB_IMAGE_TAG:-local}' && ! db_block | grep -qF '\${IMAGE_TAG'"
check "compose: ai is on default and data, and db is optional for it" bash -c "
  sed -nE '/^  ai:/,/^  [a-z0-9_-]+:$/p' '$C' >'$TMP/ai.block'
  grep -qx '      - default' '$TMP/ai.block' && grep -qx '      - data' '$TMP/ai.block' &&
  grep -A2 -x '      db:' '$TMP/ai.block' | grep -qx '        condition: service_healthy' &&
  grep -A3 -x '      db:' '$TMP/ai.block' | grep -qx '        required: false'"
check "compose: exactly two services are on data" bash -c "
  [ \"\$(grep -cx '      - data' '$C')\" -eq 2 ]"
# The image: pinned by tag and digest, built here (the deploy never pulls), with the init script inside.
PG_DOCKERFILE="$DEPLOY/postgres/Dockerfile"
check "deploy/postgres/Dockerfile: FROM the pgvector image pinned by tag and digest" bash -c "
  grep -Eqx 'FROM pgvector/pgvector:0\\.8\\.0-pg17@sha256:[0-9a-f]{64}' '$PG_DOCKERFILE'"
check "the CI Postgres image has the same tag and digest as deploy/postgres/Dockerfile" bash -c "
  a=\$(sed -n 's/^FROM //p' '$PG_DOCKERFILE'); b=\$(sed -n 's/^ *image: *\\(pgvector\\/pgvector:[^ ]*\\)$/\\1/p' '$REPO/.github/workflows/ci.yaml')
  [ -n \"\$a\" ] && [ \"\$a\" = \"\$b\" ]"
check "deploy/postgres/Dockerfile copies the init scripts into the image" grep -Eq '^COPY .*initdb/? /docker-entrypoint-initdb.d/?$' "$PG_DOCKERFILE"
INITDB="$DEPLOY/postgres/initdb/10-role-and-extension.sh"
check "init script: passes shellcheck-clean basics (strict mode, no set -x, no echo of the password)" bash -c "
  grep -q 'set -euo pipefail' '$INITDB' && ! grep -Eq 'set -[a-z]*x' '$INITDB' && ! grep -Eq 'echo.*(PASSWORD|\\\$pw)' '$INITDB'"
check "init script: the password is read from the environment inside psql, never an argument" bash -c "
  grep -q '\\\\getenv' '$INITDB' && ! grep -Eq 'psql.*(-v|--set)[ =]*[a-z_]*pass' '$INITDB' && ! grep -Eq 'PASSWORD +.\\\$' '$INITDB'"
check "init script: creates the owner role without superuser, the database it owns, and the extension" bash -c "
  grep -q 'NOSUPERUSER' '$INITDB' && grep -q 'CREATE DATABASE' '$INITDB' && grep -q 'OWNER' '$INITDB' &&
  grep -q 'CREATE EXTENSION IF NOT EXISTS vector' '$INITDB'"
check "init script: log_statement and log_min_error_statement are silenced BEFORE the password statement" bash -c "
  a=\$(grep -n \"SET log_statement = 'none'\" '$INITDB' | head -1 | cut -d: -f1)
  b=\$(grep -n \"SET log_min_error_statement = 'panic'\" '$INITDB' | head -1 | cut -d: -f1)
  c=\$(grep -n 'CREATE ROLE .*PASSWORD' '$INITDB' | head -1 | cut -d: -f1)
  [ -n \"\$a\" ] && [ -n \"\$b\" ] && [ -n \"\$c\" ] && [ \"\$a\" -lt \"\$c\" ] && [ \"\$b\" -lt \"\$c\" ]"
check "init script: \\connect uses the plain validated name (no quoting), and the name regex stays" bash -c "
  grep -qx '\\\\connect :db_name' '$INITDB' && ! grep -q 'connect :\"' '$INITDB' && grep -qF '^[a-z][a-z0-9_]{0,62}\$' '$INITDB'"
if command -v shellcheck >/dev/null 2>&1; then
  check "init script passes shellcheck" shellcheck "$INITDB"
else
  echo "skip - shellcheck: not installed here"
fi
check "db.env.example holds placeholders only" bash -c "
  grep -q '^POSTGRES_PASSWORD=' '$DEPLOY/postgres/db.env.example' && ! grep -E 'PASSWORD=' '$DEPLOY/postgres/db.env.example' | grep -qv '=change-me'"
if PATH=$REAL_PATH docker compose version >/dev/null 2>&1; then
  check "docker compose config: without the profile there is no db and ai still starts alone" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example docker compose config >'$TMP/off.out' 2>&1 &&
    ! grep -q '^  db:' '$TMP/off.out' && grep -q '^  ai:' '$TMP/off.out'"
  check "docker compose config: with --profile rag-db the db service and the pgdata volume are there" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example DB_ENV_FILE=deploy/postgres/db.env.example docker compose --profile rag-db config >'$TMP/on.out' 2>&1 &&
    grep -q '^  db:' '$TMP/on.out' && grep -q 'pgdata' '$TMP/on.out' && grep -q 'internal: true' '$TMP/on.out' &&
    ! grep -q 'published: \"5432\"' '$TMP/on.out'"
else
  echo "skip - docker compose config for the rag-db profile: no real docker here"
fi

check "deploy.ci.env holds no account id" bash -c "! grep -Eq '[0-9]{12}|^EXPECTED_ACCOUNT_ID=' '$DEPLOY/deploy.ci.env'"

# The instance policy as committed: what Bedrock, Transcribe and the transcripts may touch.
POLICY="$DEPLOY/iam/instance-policy.json"
check "instance policy: no wildcard in the Bedrock statement, in the file or in 40-iam.sh" json_check "$POLICY" \
  '[(sorted(listify(s["Action"])), listify(s["Resource"])) for s in st if any(a.startswith("bedrock:") for a in listify(s["Action"]))]
   == [(["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"], ["BEDROCK_RESOURCES"])]'
check "40-iam.sh builds no Bedrock resource with a wildcard" bash -c "! grep -E 'arn:aws:bedrock' '$DEPLOY/40-iam.sh' | grep -Fq '*'"
check "instance policy: the three Transcribe job actions, on therabrief-* jobs only" json_check "$POLICY" \
  '[(sorted(listify(s["Action"])), s["Resource"]) for s in st if any(a.startswith("transcribe:") for a in listify(s["Action"]))]
   == [(["transcribe:DeleteTranscriptionJob", "transcribe:GetTranscriptionJob", "transcribe:StartTranscriptionJob"],
        "arn:aws:transcribe:us-east-1:ACCT:transcription-job/therabrief-*")]'
check "instance policy: delete only recordings, transcripts and clinic handbook files" json_check "$POLICY" \
  '[(listify(s["Action"]), listify(s["Resource"])) for s in st if any(a.startswith("s3:Delete") for a in listify(s["Action"]))]
   == [(["s3:DeleteObject"], ["arn:aws:s3:::BUCKET/audio/*", "arn:aws:s3:::BUCKET/transcripts/*"]),
       (["s3:DeleteObject"], ["arn:aws:s3:::BUCKET/pdf/*"]),
       (["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], ["arn:aws:s3:::BUCKET/clinic/*"])]'
check "instance policy: Query on the notes processing-index" json_check "$POLICY" \
  '[listify(s["Action"]) for s in st if "arn:aws:dynamodb:us-east-1:ACCT:table/therabrief-notes/index/processing-index" in listify(s["Resource"])]
   == [["dynamodb:Query"]]'
check "instance policy: the assistant actions table gets Get, Put, Update and Query, and nothing else" json_check "$POLICY" \
  '[(sorted(listify(s["Action"])), listify(s["Resource"])) for s in st if any("therabrief-assistant-actions" in r for r in listify(s["Resource"]))]
   == [(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem"],
        ["arn:aws:dynamodb:us-east-1:ACCT:table/therabrief-assistant-actions"])]'
check "instance policy: no DeleteItem on the assistant actions table" json_check "$POLICY" \
  'not any("dynamodb:DeleteItem" in listify(s["Action"]) and any("therabrief-assistant-actions" in r for r in listify(s["Resource"])) for s in st)'
check "instance policy: reads exactly the three app secrets (db-secrets included)" json_check "$POLICY" \
  'sorted(r for s in st if "secretsmanager:GetSecretValue" in listify(s["Action"]) for r in listify(s["Resource"])) == [
     "arn:aws:secretsmanager:us-east-1:ACCT:secret:therabrief/dev/app-secrets-??????",
     "arn:aws:secretsmanager:us-east-1:ACCT:secret:therabrief/dev/db-secrets-??????",
     "arn:aws:secretsmanager:us-east-1:ACCT:secret:therabrief/dev/dev-jwt-secret-??????"]
   and {a for a in actions if a.startswith("secretsmanager:")} == {"secretsmanager:GetSecretValue"}'
check "instance policy: no Scan or wildcard action, DeleteItem only on the notes table" json_check "$POLICY" \
  'not any(a == "dynamodb:Scan" or a.endswith("*") for a in actions)
   and [(listify(s["Action"]), listify(s["Resource"])) for s in st if "dynamodb:DeleteItem" in listify(s["Action"])]
   == [(["dynamodb:DeleteItem"], ["arn:aws:dynamodb:us-east-1:ACCT:table/therabrief-notes"])]'
check "deployer policy: time to live actions only on therabrief-* tables" json_check "$DEPLOY/iam/deployer-policy.json" \
  '[s["Resource"] for s in st if any(a.startswith("dynamodb:") and "TimeToLive" in a for a in listify(s["Action"]))]
   == ["arn:aws:dynamodb:us-east-1:ACCT:table/therabrief-*"]
   and {a for a in actions if "TimeToLive" in a} == {"dynamodb:UpdateTimeToLive", "dynamodb:DescribeTimeToLive"}'
check "the deployer policy never reads a secret" json_check "$DEPLOY/iam/deployer-policy.json" \
  '"secretsmanager:GetSecretValue" not in actions and not any(a in ("secretsmanager:*", "*") for a in actions)'
# 26-db-secret.sh runs as the deployer: describe and create the db secret (teardown deletes it), never read it.
check "deployer policy: may describe, create, tag and delete the db secret, and never read it" json_check "$DEPLOY/iam/deployer-policy.json" \
  '__import__("fnmatch") and any(s["Effect"] == "Allow"
       and {"secretsmanager:CreateSecret", "secretsmanager:DescribeSecret", "secretsmanager:TagResource", "secretsmanager:DeleteSecret"} <= set(listify(s["Action"]))
       and "secretsmanager:GetSecretValue" not in listify(s["Action"])
       and any(__import__("fnmatch").fnmatchcase("arn:aws:secretsmanager:us-east-1:ACCT:secret:therabrief/dev/db-secrets-AbCdEf", r) for r in listify(s["Resource"]))
       for s in st)'
check "instance policy: read and write on transcripts/ in the files bucket" json_check "$POLICY" \
  '[sorted(listify(s["Action"])) for s in st if s["Resource"] == "arn:aws:s3:::BUCKET/transcripts/*"] == [["s3:GetObject", "s3:PutObject"]]'
# shellcheck disable=SC2016
check "the dev logins are on the users volume, owned by node, mode 700" bash -c '
  grep -qx "      - users:/data/users" "$1/docker-compose.yml" && grep -A1 -x "volumes:" "$1/docker-compose.yml" | grep -qx "  users:" &&
  grep -qx "RUN install -d -o node -g node -m 700 /data/users" "$1/services/frontend/Dockerfile" &&
  grep -qx "DEV_USERS_FILE=/data/users/dev-users.json" "$1/deploy/app.env.ec2" &&
  grep -qx "DEV_LAST_LOGIN_FILE=/data/users/dev-last-login.json" "$1/deploy/app.env.ec2"' _ "$REPO"
# The only mentions allowed are the two that say it is not used: the teardown's manual-check note.
check "no ECR anywhere, except the note that the teardown does not touch it" bash -c "
  ! grep -rniwE 'ecr|ECR_REGISTRY|amazon-ecr|ecr-login' '$DEPLOY' '$REPO/docker-compose.yml' '$REPO/.env.example' \
    '$REPO/.github' '$REPO/scripts' --exclude=test_dry_run.sh | grep -v 'does not touch ECR' | grep -q ."

# --- 1b. Workflows (grep: actionlint is not on the runners) ----------------------------------------
# Names of the deleted ECR scripts, built from parts so this file never contains them itself.
gone_a="30-""ecr"; gone_b="push-""images"
CD="$REPO/.github/workflows/cd.yaml"
CI="$REPO/.github/workflows/ci.yaml"
check "cd.yaml never runs on pull requests" bash -c "! grep -q 'pull_request' '$CD'"
check "cd.yaml runs on push to main and by hand" \
  bash -c "grep -Eq '^  push:' '$CD' && grep -Eq '^    branches: \[main\]$' '$CD' && grep -Eq '^  workflow_dispatch:' '$CD'"
check "cd.yaml never cancels a running deploy" grep -Eq '^  cancel-in-progress: false$' "$CD"
check "cd.yaml top-level permissions are contents: read" bash -c "grep -A1 -E '^permissions:' '$CD' | grep -Eq '^  contents: read$'"
# shellcheck disable=SC2016
check "cd.yaml: id-token: write only in the deploy job" bash -c '
  [ "$(grep -c "id-token: write" "$1")" -eq 1 ] || exit 1
  deploy=$(grep -n "^  deploy:" "$1" | cut -d: -f1); token=$(grep -n "id-token: write" "$1" | cut -d: -f1)
  [ -n "$deploy" ] && [ "$token" -gt "$deploy" ] && ! sed -n "$((deploy + 1)),\$p" "$1" | grep -Eq "^  [a-z-]+:$"' _ "$CD"
check "cd.yaml: configure-aws-credentials pinned to a commit SHA" \
  grep -Eq 'uses: aws-actions/configure-aws-credentials@[0-9a-f]{40}( |$)' "$CD"
check "cd.yaml masks the account id" grep -Eq '^ +mask-aws-account-id: true$' "$CD"
suffix=$(sed -n 's/^EXPECTED_USER_ARN_SUFFIX=//p' "$DEPLOY/deploy.ci.env")
check "deploy.ci.env accepts only the GitHub role's CD session" \
  bash -c "[[ '$suffix' == :assumed-role/therabrief-github-deploy/* ]] && grep -q 'readonly GITHUB_ROLE_NAME=\"therabrief-github-deploy\"' '$DEPLOY/lib.sh'"
check "cd.yaml role-session-name matches deploy.ci.env" grep -Eq "^ +role-session-name: ${suffix##*/}$" "$CD"
# shellcheck disable=SC2016
check "cd.yaml sets DRY_RUN=0" bash -c '
  deploy=$(grep -n "^  deploy:" "$1" | cut -d: -f1)
  [ -n "$deploy" ] && sed -n "$((deploy + 1)),\$p" "$1" | grep -Eq "^      DRY_RUN: \"0\"$"' _ "$CD"
check "cd.yaml uses ssm-deploy.sh" grep -q 'deploy/ssm-deploy.sh' "$CD"
check "the CD workflow never builds or pushes" bash -c "! grep -v '^ *#' '$CD' | grep -Eiq 'docker|buildx|compose build|$gone_b|\\<ecr\\>'"
# shellcheck disable=SC2016 # $0 and RLENGTH belong to awk, not to this script
check "cd.yaml: no \${{ }} expression inside a run: script" awk '
  /^[[:space:]]*(- )?run:/ { match($0, /^[[:space:]]*/); ind = RLENGTH; inrun = 1; if ($0 ~ /\$\{\{/) bad = 1; next }
  inrun && $0 !~ /^[[:space:]]*$/ { match($0, /^[[:space:]]*/); if (RLENGTH <= ind) inrun = 0; else if ($0 ~ /\$\{\{/) bad = 1 }
  END { exit bad }' "$CD"
check "ci.yaml still runs on every pull request and can be called by cd.yaml" \
  bash -c "grep -Eq '^  pull_request:' '$CI' && grep -Eq '^  workflow_call:' '$CI'"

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
# Every script that calls aws from a laptop or CI checks the identity (instance-deploy.sh, cognito-server-key.sh and
# user-data.sh run on the instance; cd-check.sh never calls aws).
# shellcheck disable=SC2016 # $1 and $f belong to the inner bash
check "every script that calls aws checks the identity" bash -c '
  for f in "$1"/*.sh; do
    case $(basename "$f") in lib.sh | cognito-lib.sh | instance-deploy.sh | cognito-server-key.sh | user-data.sh | cd-check.sh) continue ;; esac
    grep -Eq "^ *check_identity$" "$f" || { echo "no check_identity: $f"; exit 1; }
  done' _ "$DEPLOY"
for spec in "00-preflight.sh" "10-network.sh 203.0.113.9" "20-data.sh" "25-app-secret.sh" "26-db-secret.sh" "40-iam.sh" "45-github-oidc.sh" \
  "50-ec2.sh" "set-my-ip.sh 203.0.113.50" "ssm-deploy.sh $(printf 'e%.0s' {1..40})" \
  "seed-clinic-files.sh" "99-teardown.sh --yes $ACCT"; do
  read -r script args <<<"$spec"
  # shellcheck disable=SC2086 # $args is a list of words on purpose
  FAKE_ACCOUNT=$OTHER_ACCT deploy "$script" existing 0 $args
  check "$script refuses another account, even with DRY_RUN=0" \
    bash -c "grep -q 'wrong AWS account' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
done

# --- 2b. Dry run by default: with DRY_RUN unset, every script prints its changes and makes none -----
NO_DRY_SHA=$(printf 'b%.0s' {1..40})
for spec in "10-network.sh empty 203.0.113.9" "20-data.sh empty" "25-app-secret.sh empty" "26-db-secret.sh empty" "40-iam.sh empty" "45-github-oidc.sh empty" \
  "50-ec2.sh empty" "set-my-ip.sh existing 203.0.113.50" "ssm-deploy.sh existing $NO_DRY_SHA" \
  "seed-clinic-files.sh empty" "99-teardown.sh existing --yes $ACCT"; do
  read -r script state args <<<"$spec"
  # shellcheck disable=SC2086 # $args is a list of words on purpose
  deploy "$script" "$state" unset $args
  check "with no DRY_RUN set nothing is changed: $script" bash -c "out_has() { grep -Fq -- \"\$1\" '$TMP/out'; }
    out_has 'DRY RUN' && out_has 'DRY_RUN=0' && ! grep -v -- ' --dry-run' '$TMP/log' | grep -Eq '$MUTATING'"
done
deploy ssm-deploy.sh existing unset "$NO_DRY_SHA"
check "with no DRY_RUN set ssm-deploy sends nothing" out_has "dry run: nothing was sent"
deploy 99-teardown.sh existing unset --yes "$ACCT"
check "with no DRY_RUN set teardown --yes says how to delete for real" out_has "To delete everything: DRY_RUN=0"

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
check "20-data prints 4 create-table" [ "$(grep -c 'create-table' "$TMP/out")" -eq 4 ]
check "20-data creates the assistant actions table: therapist_id HASH, proposal_id RANGE, pay per request" \
  grep -Eq 'create-table --table-name therabrief-assistant-actions --billing-mode PAY_PER_REQUEST .*AttributeName=therapist_id,AttributeType=S AttributeName=proposal_id,AttributeType=S --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=proposal_id,KeyType=RANGE' "$TMP/out"
check "20-data creates the assistant actions table without an index" bash -c \
  "! grep 'create-table --table-name therabrief-assistant-actions' '$TMP/out' | grep -q 'global-secondary-indexes'"
check "20-data turns on time to live on expires_at of the actions table" \
  grep -q 'update-time-to-live --table-name therabrief-assistant-actions --time-to-live-specification Enabled=true,AttributeName=expires_at' "$TMP/out"
check "20-data turns on time to live on no other table" bash -c \
  "[ \"\$(grep -c 'update-time-to-live' '$TMP/out')\" -eq 1 ]"
for want in "AttributeName=sk,AttributeType=S" "patient-index" "PAY_PER_REQUEST" "create-bucket" \
  "BlockPublicAcls=true" "AES256" "aws:SecureTransport" "http://localhost:8080" "https://therabrief.oz-ai.click" "AbortIncompleteMultipartUpload" \
  "create-secret" "--secret-string file://"; do
  check "20-data prints $want" out_has "$want"
done
check "20-data never shows a secret value on a command line" bash -c "! grep -E 'secret-string [^f]' '$TMP/out'"
check "20-data creates the notes table with the sparse processing-index" \
  grep -q 'create-table --table-name therabrief-notes .*processing-index.*KEYS_ONLY' "$TMP/out"

# The notes index on a table that already exists.
updates() { grep -c '^dynamodb update-table' "$TMP/log"; }
deploy 20-data.sh existing 1
check "20-data leaves an existing processing-index alone" bash -c "! grep -q 'update-table' '$TMP/out'"
FAKE_INDEX_STATUS=None deploy 20-data.sh existing 1
check "20-data dry run prints the update-table that adds the index" \
  grep -q 'update-table --table-name therabrief-notes .*AttributeName=processing,AttributeType=S.*processing-index' "$TMP/out"
check "20-data dry run does not add the index" log_has_no_changes
rc=0
FAKE_INDEX_STATUS=None deploy 20-data.sh existing 0 || rc=$?
check "20-data adds a missing index once and finishes" bash -c "[ $rc -eq 0 ] && [ $(updates) -eq 1 ] && grep -q 'data done' '$TMP/out'"
FAKE_INDEX_STATUS=CREATING INDEX_WAIT_SECONDS=0 deploy 20-data.sh existing 0
check "20-data does not add an index that is still being built, and says when it gives up" \
  bash -c "[ $(updates) -eq 0 ] && grep -q 'ERROR: table therabrief-notes is not ACTIVE' '$TMP/out'"

# The app secret: typed keys, generated service secret, nothing printed or on a command line.
mkdir -p "$TMP/secret-tmp"
# app_secret STATE INPUT_LINES...: a real run (against the fake) with these lines typed at the prompts.
app_secret() {
  local state=$1
  shift
  rc=0
  TMPDIR="$TMP/secret-tmp" deploy 25-app-secret.sh "$state" 0 < <(printf '%s\n' "$@") || rc=$?
}
sent_secret_ok() {
  python3 - "$TMP/secret.out" "$FAKE_PK" "$FAKE_SK" <<'PY'
import json, re, sys
d = json.load(open(sys.argv[1]))
ok = (sorted(d) == ["HANDBOOK_SERVICE_SECRET", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "SUMMARY_SERVICE_SECRET"]
      and d["LANGFUSE_PUBLIC_KEY"] == sys.argv[2] and d["LANGFUSE_SECRET_KEY"] == sys.argv[3]
      and re.fullmatch(r"[A-Za-z0-9_-]{64}", d["SUMMARY_SERVICE_SECRET"])
      and re.fullmatch(r"[A-Za-z0-9_-]{64}", d["HANDBOOK_SERVICE_SECRET"]))
sys.exit(0 if ok else 1)
PY
}
nothing_leaked() {
  local generated
  generated=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["SUMMARY_SERVICE_SECRET"]); print(d["HANDBOOK_SERVICE_SECRET"])' "$TMP/secret.out") &&
    [ -n "$generated" ] && ! grep -Fq -e "$FAKE_PK" -e "$FAKE_SK" -e "$generated" "$TMP/out" "$TMP/log" &&
    [ -z "$(ls -A "$TMP/secret-tmp")" ]
}
deploy 25-app-secret.sh empty 1 </dev/null
check "25-app-secret dry run: prints the create, asks for no key" \
  bash -c "grep -q 'create-secret --name therabrief/dev/app-secrets' '$TMP/out' && ! grep -q 'Langfuse public key' '$TMP/out'"
check "25-app-secret dry run changes nothing" log_has_no_changes
app_secret empty "$FAKE_PK" "$FAKE_SK"
check "25-app-secret creates the secret" \
  bash -c "[ $rc -eq 0 ] && grep -q '^secretsmanager create-secret --name therabrief/dev/app-secrets ' '$TMP/log'"
check "25-app-secret sends both typed keys and a 64-character service secret" sent_secret_ok
check "25-app-secret prints nothing secret, passes none as an argument and leaves no file" nothing_leaked
app_secret existing "$FAKE_PK" "$FAKE_SK"
check "25-app-secret updates a secret that exists" bash -c "
  [ $rc -eq 0 ] && grep -q '^secretsmanager put-secret-value --secret-id therabrief/dev/app-secrets ' '$TMP/log' &&
  ! grep -q 'create-secret' '$TMP/log'"
check "25-app-secret update sends the same three keys" sent_secret_ok
check "25-app-secret update leaks nothing" nothing_leaked
check "25-app-secret never reads a secret (the deployer policy cannot)" bash -c "
  ! grep -v '^ *#' '$DEPLOY/25-app-secret.sh' | grep -q 'get-secret-value' && ! grep -q 'get-secret-value' '$TMP/log'"

# The db secret (26-db-secret.sh, decision 57): created once with create-secret, never overwritten, never read
# (the deployer policy has no GetSecretValue). Postgres keeps the passwords it was first given on its volume.
db_sent_ok() {
  python3 - "$TMP/secret.out" <<'PY'
import json, re, sys
d = json.load(open(sys.argv[1]))
keys = ["AI_DB_PASSWORD", "POSTGRES_PASSWORD", "RAG_HASH_KEY"]
ok = (sorted(d) == keys and all(isinstance(d[k], str) and re.fullmatch(r"[A-Za-z0-9_-]{64}", d[k]) for k in keys)
      and len(set(d.values())) == len(keys))
sys.exit(0 if ok else 1)
PY
}
db_nothing_leaked() {
  local generated
  generated=$(python3 -c 'import json,sys; [print(v) for v in json.load(open(sys.argv[1])).values()]' "$TMP/secret.out") &&
    [ -n "$generated" ] && ! grep -Fq -e "$generated" "$TMP/out" "$TMP/log" && [ -z "$(ls -A "$TMP/secret-tmp")" ]
}
no_secret_call() { ! grep -Eq '^secretsmanager (create-secret|put-secret-value|update-secret|get-secret-value)' "$TMP/log"; }
TMPDIR="$TMP/secret-tmp" deploy 26-db-secret.sh empty 1
check "26-db-secret dry run: prints the create and says what the real run does" bash -c "
  grep -q 'create-secret --name therabrief/dev/db-secrets' '$TMP/out' && grep -q 'DRY_RUN=0 makes three random values' '$TMP/out'"
check "26-db-secret dry run changes nothing" log_has_no_changes
check "26-db-secret dry run leaves no file" bash -c "[ -z \"\$(ls -A '$TMP/secret-tmp')\" ]"
rc=0
TMPDIR="$TMP/secret-tmp" deploy 26-db-secret.sh empty 0 || rc=$?
check "26-db-secret creates the secret, with create-secret only" bash -c "
  [ $rc -eq 0 ] && [ \"\$(grep -c '^secretsmanager create-secret --name therabrief/dev/db-secrets ' '$TMP/log')\" -eq 1 ] &&
  ! grep -Eq '^secretsmanager (put-secret-value|update-secret|get-secret-value)' '$TMP/log'"
check "26-db-secret sends three different 64-character URL-safe values" db_sent_ok
check "26-db-secret prints no value, passes none as an argument and leaves no file" db_nothing_leaked
for dry in 1 0; do
  rc=0
  TMPDIR="$TMP/secret-tmp" deploy 26-db-secret.sh existing "$dry" || rc=$?
  ok=0
  [ "$rc" -ne 0 ] && grep -q 'ERROR: secret therabrief/dev/db-secrets exists' "$TMP/out" && [ ! -e "$TMP/secret.out" ] &&
    no_secret_call && ok=1
  check "26-db-secret refuses a secret that exists (DRY_RUN=$dry): never overwrites, never reads" [ "$ok" -eq 1 ]
done
check "26-db-secret never reads or overwrites a secret (no such command in the script)" bash -c "
  ! grep -v '^ *#' '$DEPLOY/26-db-secret.sh' | grep -Eq 'get-secret-value|put-secret-value|update-secret'"

# The clinic handbook seed (seed-clinic-files.sh): dry run by default, one upload per repo file, and a
# file already in the bucket is skipped, so a second run changes nothing.
deploy seed-clinic-files.sh empty 1
check "seed dry run prints an upload for each repo handbook file" bash -c "
  grep -q 'put-object --bucket therabrief-files-$ACCT-us-east-1 --key clinic/handbook/cancellations.md' '$TMP/out' &&
  grep -q 'key clinic/handbook/session-preparation.md' '$TMP/out'"
check "seed dry run changes nothing" log_has_no_changes
deploy seed-clinic-files.sh existing 1
check "seed skips a file that is already in the handbook" bash -c "
  grep -q 'already in the clinic handbook: cancellations.md (skipped)' '$TMP/out' && ! grep -q 'put-object' '$TMP/out'"
deploy seed-clinic-files.sh empty 0
check "seed uploads a file with its metadata, marked as the seed" bash -c "
  grep -q '^s3api put-object --bucket therabrief-files-$ACCT-us-east-1 --key clinic/handbook/cancellations.md .*--content-type text/markdown --metadata name=cancellations.md,title=' '$TMP/log' &&
  grep -q 'uploaded-by=seed' '$TMP/log'"
# bad_input NAME PUBLIC SECRET: refused before anything is written, without echoing what was typed.
bad_input() {
  app_secret empty "$2" "$3"
  check "25-app-secret refuses $1" bash -c "
    [ $rc -ne 0 ] && grep -q 'ERROR: .*Langfuse' '$TMP/out' && ! grep -Eq 'create-secret|put-secret-value' '$TMP/log' &&
    ! grep -q 'typed-value' '$TMP/out'"
}
bad_input "an empty public key" "" "$FAKE_SK"
bad_input "an empty secret key" "$FAKE_PK" ""
bad_input "swapped keys" "sk-lf-typed-value" "pk-lf-typed-value"
bad_input "a key with a quote" 'pk-lf-typed-value"' "$FAKE_SK"
# shellcheck disable=SC2016 # the dollar sign is the test
bad_input "a key with a dollar sign" "$FAKE_PK" 'sk-lf-typed-value$HOME'

deploy 40-iam.sh empty 1
check "40-iam dry run: no change made" log_has_no_changes
for want in create-role put-role-policy "attach-role-policy" "AmazonSSMManagedInstanceCore" \
  create-instance-profile add-role-to-instance-profile; do
  check "40-iam prints $want" out_has "$want"
done

# Bedrock: the instance policy names exactly the models in deploy.env, never a pattern.
# iam_env LINE...: the dummy settings with these lines in place of the same keys.
iam_env() {
  local line
  cp "$TMP/deploy.env" "$TMP/iam.env"
  for line in "$@"; do
    sed -i "/^${line%%=*}=/d" "$TMP/iam.env"
    printf '%s\n' "$line" >>"$TMP/iam.env"
  done
}
iam_refuses() { # NAME LINE...
  local name=$1
  shift
  iam_env "$@"
  DEPLOY_ENV="$TMP/iam.env" deploy 40-iam.sh empty 0
  check "40-iam refuses $name (no AWS call)" bash -c "grep -q 'ERROR: BEDROCK_' '$TMP/out' && [ ! -s '$TMP/log' ]"
}
iam_refuses "an empty chat model ID" "BEDROCK_CHAT_MODEL_ID="
iam_refuses "an empty embedding model ID" "BEDROCK_EMBEDDING_MODEL_ID="
iam_refuses "a wildcard model ID" "BEDROCK_CHAT_MODEL_ID='test.*'"
iam_refuses "an ARN as a model ID" "BEDROCK_CHAT_MODEL_ID=arn:aws:bedrock:us-east-1::foundation-model/x"
iam_refuses "a global inference profile" "BEDROCK_CHAT_MODEL_ID=global.test.chat-model-v1:0"
iam_refuses "an inference profile of another geography" "BEDROCK_CHAT_MODEL_ID=eu.test.chat-model-v1:0"
iam_refuses "a us. profile without its destination regions" "BEDROCK_CHAT_MODEL_ID=us.test.chat-model-v1:0"
iam_refuses "a destination region that is a pattern" "BEDROCK_CHAT_MODEL_ID=us.test.chat-model-v1:0" "BEDROCK_PROFILE_REGIONS='us-*'"

# bedrock_resources EXPECTED...: the rendered policy's Bedrock resources are exactly these.
bedrock_resources() {
  python3 - "$TMP/policy.out" "$@" <<'PY'
import json, sys
statements = json.load(open(sys.argv[1]))["Statement"]
got = [s["Resource"] for s in statements if s["Sid"] == "BedrockModels"][0]
sys.exit(0 if sorted(got) == sorted(sys.argv[2:]) else 1)
PY
}
FM=arn:aws:bedrock:us-east-1::foundation-model
rm -f "$TMP/policy.out"
deploy 40-iam.sh empty 0
check "40-iam renders the two foundation model ARNs" bedrock_resources "$FM/test.chat-model-v1:0" "$FM/test.embed-model-v1:0"
iam_env "BEDROCK_CHAT_MODEL_ID=us.test.chat-model-v1:0" "BEDROCK_PROFILE_REGIONS='us-east-2 us-west-2'"
rm -f "$TMP/policy.out"
DEPLOY_ENV="$TMP/iam.env" deploy 40-iam.sh empty 0
check "40-iam renders a us. profile with the model in the source and destination regions" bedrock_resources \
  "arn:aws:bedrock:us-east-1:$ACCT:inference-profile/us.test.chat-model-v1:0" "$FM/test.chat-model-v1:0" \
  "arn:aws:bedrock:us-east-2::foundation-model/test.chat-model-v1:0" \
  "arn:aws:bedrock:us-west-2::foundation-model/test.chat-model-v1:0" "$FM/test.embed-model-v1:0"
check "40-iam leaves no placeholder in the policy" bash -c "! grep -Eq 'ACCT|BUCKET|BEDROCK_' '$TMP/policy.out'"

deploy 40-iam.sh empty 1
check "40-iam warns when the chat model differs from the one the app calls" out_has "differs from BEDROCK_CHAT_MODEL_ID in app.env.ec2"
check "40-iam warns when the embedding model differs from the one the app calls" \
  out_has "differs from BEDROCK_EMBEDDING_MODEL_ID in app.env.ec2"
iam_env "BEDROCK_CHAT_MODEL_ID=us.anthropic.claude-haiku-5-5" "BEDROCK_PROFILE_REGIONS='us-east-2 us-west-2'" "BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0"
DEPLOY_ENV="$TMP/iam.env" deploy 40-iam.sh empty 1
check "40-iam does not warn when they match" bash -c "grep -q 'IAM done' '$TMP/out' && ! grep -q 'differs from' '$TMP/out'"
rm -f "$TMP/policy.out"
DEPLOY_ENV="$TMP/iam.env" deploy 40-iam.sh empty 0
check "40-iam allows invoking the models the app calls, the embedding model included" bedrock_resources \
  "arn:aws:bedrock:us-east-1:$ACCT:inference-profile/us.anthropic.claude-haiku-5-5" \
  "$FM/anthropic.claude-haiku-5-5" "arn:aws:bedrock:us-east-2::foundation-model/anthropic.claude-haiku-5-5" \
  "arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-haiku-5-5" "$FM/amazon.titan-embed-text-v2:0"
iam_env "BEDROCK_CHAT_MODEL_ID=us.anthropic.claude-haiku-5-5" "BEDROCK_PROFILE_REGIONS='us-east-2 us-west-2'" \
  "BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0" "BEDROCK_FALLBACK_CHAT_MODEL_ID=amazon.nova-pro-v1:0"
rm -f "$TMP/policy.out"
DEPLOY_ENV="$TMP/iam.env" deploy 40-iam.sh empty 0
check "40-iam keeps the fallback chat model allowed next to the new one (rollback is one app setting)" bedrock_resources \
  "arn:aws:bedrock:us-east-1:$ACCT:inference-profile/us.anthropic.claude-haiku-5-5" \
  "$FM/anthropic.claude-haiku-5-5" "arn:aws:bedrock:us-east-2::foundation-model/anthropic.claude-haiku-5-5" \
  "arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-haiku-5-5" "$FM/amazon.titan-embed-text-v2:0" \
  "$FM/amazon.nova-pro-v1:0"
iam_refuses "a fallback chat model that is a pattern" "BEDROCK_FALLBACK_CHAT_MODEL_ID='amazon.*'"

deploy 45-github-oidc.sh empty 1
check "45-github-oidc dry run: no change made" log_has_no_changes
for want in create-open-id-connect-provider "--url https://token.actions.githubusercontent.com" \
  "--client-id-list sts.amazonaws.com" "create-role --role-name therabrief-github-deploy" \
  "put-role-policy --role-name therabrief-github-deploy" "Key=Project,Value=therabrief"; do
  check "45-github-oidc prints $want" out_has "$want"
done
check "45-github-oidc prints the command for the role ARN, not the ARN" \
  bash -c "grep -q 'get-role --role-name therabrief-github-deploy --query Role.Arn' '$TMP/out' && ! grep -q ':role/therabrief-github-deploy' '$TMP/out'"

deploy 50-ec2.sh empty 1
check "50-ec2 dry run: no change made" log_has_no_changes
for want in run-instances "HttpTokens=required" "HttpPutResponseHopLimit=2" "Encrypted=true" \
  "CpuCredits=standard" "al2023-ami-kernel-default-x86_64" associate-address; do
  check "50-ec2 prints $want" out_has "$want"
done

# --- 4. Everything exists, DRY_RUN=1: the scripts are idempotent ---------------------------------
# HTTPS: 443 for the owner's /32 only, port 80 open as its own labelled rule, the old owner rules replaced,
# an existing open rule kept, the egress logic untouched. (The fake answers FAKE_OPEN80.)
deploy 10-network.sh empty 1 203.0.113.9
check "10-network opens 443 to the owner only" bash -c "
  grep -q 'authorize-security-group-ingress.*FromPort=443,ToPort=443,IpRanges=\\[{CidrIp=203.0.113.9/32,Description=owner-ip}' '$TMP/out' &&
  ! grep -q 'FromPort=80,ToPort=80,IpRanges=\\[{CidrIp=203.0.113.9' '$TMP/out'"
check "10-network still limits outbound to TCP 443" bash -c "
  grep -q 'revoke-security-group-egress.*IpProtocol=-1' '$TMP/out' && grep -q 'authorize-security-group-egress.*FromPort=443,ToPort=443' '$TMP/out'"
FAKE_OPEN80=no deploy 10-network.sh existing 1 203.0.113.9
check "10-network adds the open port-80 rule, labelled, when it is missing" bash -c "
  grep -q 'FromPort=80,ToPort=80,IpRanges=\\[{CidrIp=0.0.0.0/0,Description=acme-http-open}' '$TMP/out'"
deploy 10-network.sh existing 1 203.0.113.9
check "10-network keeps an open port-80 rule that exists (no second one)" bash -c "
  grep -q 'the open port-80 rule exists' '$TMP/out' && ! grep -q 'Description=acme-http-open' '$TMP/out'"
check "10-network revokes the old owner rules and never the open port-80 rule" bash -c "
  grep -q 'revoke-security-group-ingress.*sgr-0in80 sgr-0in443' '$TMP/out' && ! grep -q 'sgr-0open80' '$TMP/out'"
check "the old-rule query excludes the open port-80 rule by its CIDR" bash -c "
  grep -q 'CidrIpv4!=.0.0.0.0/0.' '$TMP/log'"

for s in 10-network.sh 20-data.sh 40-iam.sh 45-github-oidc.sh 50-ec2.sh; do
  if [[ $s == 10-network.sh ]]; then deploy "$s" existing 1 203.0.113.9; else deploy "$s" existing 1; fi
  check "$s re-run: exit 0" grep -q ' done' "$TMP/out"
  check "$s re-run: no change made" log_has_no_changes
  check "$s re-run: creates nothing" bash -c "! grep -Eq 'create-|run-instances|allocate-address|associate-address' '$TMP/out'"
done
deploy 50-ec2.sh existing 1
check "50-ec2 re-run says it will not launch a second one" out_has "not launching a second one"
deploy 10-network.sh existing 1 203.0.113.9
check "10-network re-run: EC2 checks permissions with --dry-run" grep -q 'authorize-security-group-ingress.* --dry-run' "$TMP/log"

deploy 45-github-oidc.sh existing 1
check "45-github-oidc re-run: the trust policy is rewritten" out_has "update-assume-role-policy --role-name therabrief-github-deploy"
check "45-github-oidc leaves a provider that has the audience alone" bash -c "! grep -q add-client-id '$TMP/out'"
FAKE_OIDC_CLIENTS=other.example deploy 45-github-oidc.sh existing 1
check "45-github-oidc adds the sts.amazonaws.com audience when it is missing" \
  out_has "add-client-id-to-open-id-connect-provider"

# The user data the instance would run: every placeholder is filled, and a missing or badly formed
# plugin setting stops 50-ec2.sh before any AWS call (fail closed).
rm -f "$TMP/user-data.out"
deploy 50-ec2.sh noinstance 1
check "no placeholder left in user-data" bash -c "[ -s '$TMP/user-data.out' ] && ! grep -Eq '__[A-Z0-9_]+__' '$TMP/user-data.out'"
check "user-data gets the Compose and buildx versions and checksums" bash -c "
  grep -qx 'COMPOSE_VERSION=\"2.20.0\"' '$TMP/user-data.out' && grep -qx 'COMPOSE_SHA256=\"$(printf '%064d' 0)\"' '$TMP/user-data.out' &&
  grep -qx 'BUILDX_VERSION=\"0.0.1\"' '$TMP/user-data.out' && grep -qx 'BUILDX_SHA256=\"$(printf '%064d' 1)\"' '$TMP/user-data.out'"
check "50-ec2 launches the instance type and disk from the settings" bash -c "
  grep -q 'run-instances' '$TMP/log' && grep -q -- '--instance-type t3.xlarge' '$TMP/log' && grep -q 'VolumeSize=30,VolumeType=gp3' '$TMP/log'"
check "every placeholder of user-data.sh is filled by 50-ec2.sh" bash -c "
  for p in \$(grep -o '__[A-Z0-9_]*__' '$DEPLOY/user-data.sh' | sort -u); do grep -q \"\$p\" '$DEPLOY/50-ec2.sh' || exit 1; done"
for key in COMPOSE_VERSION COMPOSE_SHA256 BUILDX_VERSION BUILDX_SHA256; do
  grep -v "^$key=" "$TMP/deploy.env" >"$TMP/no-ec2.env"
  DEPLOY_ENV="$TMP/no-ec2.env" deploy 50-ec2.sh empty 1
  check "50-ec2 requires $key (fails closed, no AWS call)" bash -c "grep -q '$key is not set' '$TMP/out' && [ ! -s '$TMP/log' ]"
done
# COMPOSE_VERSION 2.20 or later: depends_on `required: false` (decision 57). 2.2.0 and 2.9.9 catch a text compare.
for bad in "BUILDX_VERSION=v0.1.0" "BUILDX_VERSION=0.1" "BUILDX_SHA256=abc" "BUILDX_SHA256=$(printf 'G%.0s' {1..64})" \
  "COMPOSE_SHA256=abc" "COMPOSE_VERSION=2.19.9" "COMPOSE_VERSION=2.2.0" "COMPOSE_VERSION=2.9.9" "COMPOSE_VERSION=1.29.2" \
  "COMPOSE_VERSION=0.99.0"; do
  grep -v "^${bad%%=*}=" "$TMP/deploy.env" >"$TMP/bad-ec2.env"
  printf '%s\n' "$bad" >>"$TMP/bad-ec2.env"
  DEPLOY_ENV="$TMP/bad-ec2.env" deploy 50-ec2.sh empty 1
  check "50-ec2 refuses $bad (fails closed, no AWS call)" bash -c "grep -q 'ERROR' '$TMP/out' && [ ! -s '$TMP/log' ]"
done
for good in 2.20.0 2.40.3 3.0.0 5.8.1 2.020.0; do
  grep -v '^COMPOSE_VERSION=' "$TMP/deploy.env" >"$TMP/ok-ec2.env"
  printf 'COMPOSE_VERSION=%s\n' "$good" >>"$TMP/ok-ec2.env"
  DEPLOY_ENV="$TMP/ok-ec2.env" deploy 50-ec2.sh empty 1
  check "50-ec2 accepts COMPOSE_VERSION=$good (2.20 or later)" bash -c "! grep -q 'ERROR' '$TMP/out' && [ -s '$TMP/log' ]"
done
# A leading zero is a decimal digit, not octal: 2.08.0 is refused with the reason, 2.020.0 (above) is accepted.
check "50-ec2 refuses COMPOSE_VERSION=2.08.0 with the reason, not an arithmetic error" bash -c "
  grep -v '^COMPOSE_VERSION=' '$TMP/deploy.env' >'$TMP/bad-ec2.env' && echo COMPOSE_VERSION=2.08.0 >>'$TMP/bad-ec2.env' &&
  out=\$(DEPLOY_ENV='$TMP/bad-ec2.env' bash '$DEPLOY/50-ec2.sh' 2>&1); grep -q 'COMPOSE_VERSION must be 2.20 or later' <<<\"\$out\" &&
  ! grep -q 'value too great' <<<\"\$out\""
check "50-ec2 names the reason for the Compose minimum" bash -c "
  grep -v '^COMPOSE_VERSION=' '$TMP/deploy.env' >'$TMP/bad-ec2.env' && echo COMPOSE_VERSION=2.19.9 >>'$TMP/bad-ec2.env' &&
  DEPLOY_ENV='$TMP/bad-ec2.env' bash '$DEPLOY/50-ec2.sh' 2>&1 | grep -q 'COMPOSE_VERSION must be 2.20 or later'"
UD="$DEPLOY/user-data.sh"
check "user-data checks both plugins against their sha256 and stops on a mismatch" bash -c "
  grep -q '^set -euo pipefail' '$UD' && [ \"\$(grep -c 'sha256sum -c -' '$UD')\" -eq 2 ] &&
  grep -q 'COMPOSE_SHA256}  /tmp/docker-compose' '$UD' && grep -q 'BUILDX_SHA256}  /tmp/docker-buildx' '$UD'"
check "git is installed in user-data" grep -Eq '^dnf install -y docker git$' "$UD"
check "the ECR credential helper is gone from user-data" bash -c "
  ! grep -Eiq '\\<ecr\\>|ecr-login|amazon-ecr|credsStore|credential' '$UD' && ! grep -q '/root/.docker/config.json' '$UD'"
check "the deleted scripts are not referenced anywhere in deploy/" bash -c "
  ! grep -rEn '$gone_a|$gone_b' '$DEPLOY' && [ ! -e '$DEPLOY/$gone_a.sh' ] && [ ! -e '$DEPLOY/$gone_b.sh' ]"

deploy set-my-ip.sh existing 1 203.0.113.50
check "set-my-ip replaces the old 443 and owner port-80 rules" bash -c "grep -q 'revoke-security-group-ingress.*sgr-0in80 sgr-0in443' '$TMP/out' && grep -q 'FromPort=443,ToPort=443,IpRanges=\\[{CidrIp=203.0.113.50/32' '$TMP/out'"
check "set-my-ip leaves the open port-80 rule alone" bash -c "! grep -q 'sgr-0open80\|acme-http-open\|0.0.0.0/0' '$TMP/out'"
check "set-my-ip dry run: no change made" log_has_no_changes

# --- 5. ssm-deploy ----------------------------------------------------------------------------------
deploy ssm-deploy.sh existing 1 not-a-sha
check "ssm-deploy refuses a short SHA" out_has "usage:"
SHA=$(printf 'a%.0s' {1..40})
deploy ssm-deploy.sh existing 1 "$SHA"
check "ssm-deploy dry run: nothing sent" log_has_no_changes
check "ssm-deploy dry run: the payload is only instance-deploy.sh" \
  bash -c "grep -Eq 'payload files: instance-deploy.sh *$' '$TMP/out'"
# Real mode, still against the fake: checks the command that would reach SSM.
deploy ssm-deploy.sh existing 0 "$SHA"
check "ssm-deploy sends one command" grep -q '^ssm send-command' "$TMP/log"
check "ssm-deploy parameters are valid JSON" python3 -m json.tool "$TMP/params.json" >/dev/null
mkdir -p "$TMP/payload"
python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["commands"][0])' "$TMP/params.json" >"$TMP/command"
sed -E 's/.*echo ([A-Za-z0-9+/=]+) \| base64.*/\1/' "$TMP/command" | base64 -d | tar -xz -C "$TMP/payload"
check "payload holds only instance-deploy.sh" bash -c "[ \"\$(ls -A '$TMP/payload')\" = instance-deploy.sh ]"
check "payload instance-deploy.sh is the repo's" cmp -s "$DEPLOY/instance-deploy.sh" "$TMP/payload/instance-deploy.sh"
check "the SSM command carries the repository, branch, disk and cache settings" bash -c "
  grep -q 'REPO_URL=https://github.com/example/repo.git DEPLOY_BRANCH=main MIN_FREE_DISK_GB=5 BUILD_CACHE_KEEP_GB=3 ' '$TMP/command'"
check "the SSM command names the three secrets" \
  grep -q 'SECRET_ID=therabrief/dev/dev-jwt-secret APP_SECRET_ID=therabrief/dev/app-secrets DB_SECRET_ID=therabrief/dev/db-secrets ' "$TMP/command"
check "the SSM command has the configured timeout" grep -q '"executionTimeout":\["1200"\]' "$TMP/params.json"
check "the SSM command carries the SHA and no account id" \
  bash -c "grep -q 'DEPLOY_SHA=$SHA' '$TMP/command' && ! grep -q '$ACCT' '$TMP/command'"
check "instance-deploy.sh never uses set -x" bash -c "! grep -v '^ *#' '$DEPLOY/instance-deploy.sh' | grep -Eq 'set -[a-z]*x'"

# Settings that reach a root shell on the instance: anything unusual is refused before any AWS call.
# deploy.env is sourced, so the values are quoted here: a test must never run what they contain.
for bad in "DEPLOY_BRANCH='main;touch x'" "DEPLOY_BRANCH='--upload-pack=x'" "DEPLOY_BRANCH=''" \
  "REPO_URL='git@github.com:x/y.git'" "REPO_URL='https://github.com/x/y.git;touch x'" "REPO_URL='https://x/a b'" \
  "MIN_FREE_DISK_GB='five'" "BUILD_CACHE_KEEP_GB='-1'"; do
  grep -v "^${bad%%=*}=" "$TMP/deploy.env" >"$TMP/bad.env"
  printf '%s\n' "$bad" >>"$TMP/bad.env"
  DEPLOY_ENV="$TMP/bad.env" deploy ssm-deploy.sh existing 0 "$SHA"
  check "ssm-deploy refuses $bad before any AWS call" bash -c "grep -q 'ERROR' '$TMP/out' && [ ! -s '$TMP/log' ]"
done

GITHUB_ACTIONS=true deploy ssm-deploy.sh existing 0 "$SHA"
check "ssm-deploy masks the instance id in GitHub Actions" out_has "::add-mask::i-0fake"
deploy ssm-deploy.sh existing 0 "$SHA"
check "ssm-deploy prints no mask command outside GitHub Actions" bash -c "! grep -q '::add-mask::' '$TMP/out'"

# --- 5b. The CD identity: deploy.ci.env as cd.yaml builds it (no EC2 settings) --------------------
{ cat "$DEPLOY/deploy.ci.env"; printf 'AWS_REGION=us-east-1\nEXPECTED_ACCOUNT_ID=%s\n' "$ACCT"; } >"$TMP/ci.env"
CD_ARN="arn:aws:sts::$ACCT:assumed-role/therabrief-github-deploy/therabrief-cd"
FAKE_ARN=$CD_ARN DEPLOY_ENV="$TMP/ci.env" deploy ssm-deploy.sh existing 0 "$SHA"
check "the CD session is accepted with the CI settings" bash -c "grep -q 'identity ok' '$TMP/out' && grep -q '^ssm send-command' '$TMP/log'"
for arn in "arn:aws:sts::$ACCT:assumed-role/therabrief-github-deploy/other-session" \
  "arn:aws:sts::$ACCT:assumed-role/other-role/therabrief-cd" "arn:aws:iam::$ACCT:user/roi"; do
  FAKE_ARN=$arn DEPLOY_ENV="$TMP/ci.env" deploy ssm-deploy.sh existing 0 "$SHA"
  check "the CI settings refuse ${arn#*:"$ACCT":}" \
    bash -c "grep -q 'wrong identity' '$TMP/out' && ! grep -Eq '$MUTATING' '$TMP/log'"
done

# --- 6. Teardown -----------------------------------------------------------------------------------
deploy 99-teardown.sh existing 0
check "teardown without --yes is a dry run" out_has "DRY RUN finished: nothing was deleted"
check "teardown without --yes: no change made" log_has_no_changes
for want in terminate-instances release-address delete-security-group delete-instance-profile \
  delete-role-policy detach-role-policy delete-role delete-bucket delete-secret "--force-delete-without-recovery" \
  "delete-role-policy --role-name therabrief-github-deploy" "delete-role --role-name therabrief-github-deploy" \
  delete-open-id-connect-provider; do
  check "teardown dry run prints $want" out_has "$want"
done
FAKE_OIDC_TAG=None deploy 99-teardown.sh existing 0
check "teardown leaves an OIDC provider that is not tagged Project=therabrief" \
  bash -c "grep -q 'not tagged Project=therabrief: left in place' '$TMP/out' && ! grep -q delete-open-id-connect-provider '$TMP/out'"
check "teardown dry run prints 2 delete-transcription-job" [ "$(grep -c 'delete-transcription-job' "$TMP/out")" -eq 2 ]
check "teardown never deletes a transcription job that is not therabrief-*" bash -c "! grep -q 'other-therabrief-job' '$TMP/out'"
check "teardown calls no ECR API" bash -c "! grep -q '^ecr ' '$TMP/log'"
check "teardown says that Cognito has its own teardown" out_has "cognito-teardown.sh"
check "teardown says the ECR console check is manual" out_has "check the ECR console yourself"
check "teardown deletes the app secret too" out_has "delete-secret --secret-id therabrief/dev/app-secrets"
check "teardown deletes the db secret too" out_has "delete-secret --secret-id therabrief/dev/db-secrets"
check "teardown dry run prints 4 delete-table" [ "$(grep -c 'delete-table' "$TMP/out")" -eq 4 ]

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
  delete-instance-profile delete-role-policy detach-role-policy "iam delete-role " \
  "iam delete-role --role-name therabrief-github-deploy" delete-open-id-connect-provider
  delete-objects delete-bucket delete-table delete-secret delete-transcription-job describe-volumes)
last=0 in_order=1
for op in "${order[@]}"; do
  line=$(grep -nF -- "$op" "$TMP/log" | head -1 | cut -d: -f1)
  if [[ -z $line || $line -le $last ]]; then in_order=0; echo "     order problem at: $op"; fi
  last=${line:-$last}
done
check "teardown --yes deletes in the planned order" [ "$in_order" -eq 1 ]
deploy 99-teardown.sh empty 0
check "teardown on an empty account finds nothing" bash -c "grep -q 'no instances' '$TMP/out' && grep -q 'no bucket' '$TMP/out' && grep -q 'no transcription jobs' '$TMP/out'"
check "teardown on an empty account finds no GitHub role or OIDC provider" \
  bash -c "grep -q 'no role therabrief-github-deploy' '$TMP/out' && grep -q 'no OIDC provider' '$TMP/out'"

# --- 7. instance-deploy.sh on a fake instance: commit, disk, build, deploy check, rollback, images ---
INST="$TMP/inst"
SHA_A=$(printf 'a%.0s' {1..40}) SHA_B=$(printf 'b%.0s' {1..40}) SHA_C=$(printf 'c%.0s' {1..40})
OLD=$(printf 'd%.0s' {1..40}) SHA_UNKNOWN=$(printf 'e%.0s' {1..40}) SHA_OFF=$(printf 'f%.0s' {1..40})
: >"$TMP/all-out"
# A fresh instance: only instance-deploy.sh, as ssm-deploy.sh unpacks it. The checkout comes from git.
inst_new() {
  rm -rf "$INST"
  mkdir -p "$INST/src" "$INST/opt" "$INST/etc"
  cp "$DEPLOY/instance-deploy.sh" "$INST/src/"
}
# inst_deploy SHA [BAD_TAG]: output in $TMP/out (also kept in $TMP/all-out), docker, git and aws calls
# in $TMP/log, exit code in $rc. The fake remote knows A, B, C and OFF; OFF is not on main.
inst_deploy() {
  : >"$TMP/log"
  rc=0
  PATH="$TMP/instbin:$PATH" FAKE_REPO="$REPO" FAKE_LOG="$TMP/log" FAKE_STATE=existing FAKE_ACCOUNT=$ACCT \
    FAKE_BAD_TAG=${2:-none} FAKE_GIT_COMMITS="$SHA_A $SHA_B $SHA_C $SHA_OFF" FAKE_GIT_OFF_BRANCH="$SHA_OFF" \
    DEPLOY_SHA=$1 DEPLOY_REGION=us-east-1 SECRET_ID=therabrief/dev/dev-jwt-secret APP_SECRET_ID=therabrief/dev/app-secrets \
    DB_SECRET_ID=therabrief/dev/db-secrets FAKE_DB_SECRET="${FAKE_DB_SECRET:-$FAKE_DB_SECRET_OK}" BUCKET_PREFIX=therabrief-files \
    WAIT_SECONDS=1 CHECK_TIMEOUT_SECONDS=1 APP_DIR="$INST/opt" ETC_DIR="$INST/etc" \
    REPO_URL=https://github.com/example/repo.git DEPLOY_BRANCH=main MIN_FREE_DISK_GB=5 BUILD_CACHE_KEEP_GB=3 \
    bash "$INST/src/instance-deploy.sh" >"$TMP/out" 2>&1 || rc=$?
  cat "$TMP/out" >>"$TMP/all-out"
}
no_secret_or_token() {
  ! grep -Fq -e "$FAKE_SECRET" -e "$FAKE_TOKEN" -e "$FAKE_SERVICE_SECRET" -e "$FAKE_PK" -e "$FAKE_SK" "$TMP/out"
}
mode_600() { [ "$(stat -c %a "$1")" = 600 ]; }
# The release on the instance: every file outside the checkout. "Nothing changed" means this is the same.
release_state() { (cd "$INST" && find opt etc -path opt/src -prune -o -type f -print | sort | xargs -r sha256sum); }
# Refused before the release: same state, no docker call, no secret read, and the given message.
refused_untouched() {
  [ "$rc" -eq 1 ] && grep -q "$1" "$TMP/out" && grep -q 'nothing changed' "$TMP/out" &&
    [ "$(release_state)" = "$before" ] && ! grep -q '^docker ' "$TMP/log" && ! grep -q 'get-secret-value' "$TMP/log"
}
builds() { grep -c '^docker compose build' "$TMP/log"; }
ups_never_build() { ! grep '^docker compose up' "$TMP/log" | grep -v -- '--no-build --pull never' | grep -q .; }

inst_new
inst_deploy "$SHA_A" "$SHA_A"
check "first deploy that fails: nothing to roll back to, exit 1" \
  bash -c "[ $rc -eq 1 ] && grep -q 'nothing to roll back to' '$TMP/out' && [ ! -e '$INST/opt/last-good-sha' ]"

inst_new
inst_deploy "$SHA_A"
check "deploy passes: exit 0 and 'deployed <sha>'" bash -c "[ $rc -eq 0 ] && grep -q '^deployed $SHA_A$' '$TMP/out'"
check "deploy passes: the allowed branch is fetched from the repository" \
  grep -q '^git -C .* fetch -q --no-tags origin +refs/heads/main:refs/remotes/origin/main$' "$TMP/log"
check "deploy passes: the commit is checked out detached" grep -q "^git -C .* checkout -q --detach --force $SHA_A$" "$TMP/log"
check "deploy passes: built once, from the checkout, with the SHA as tag" \
  bash -c "[ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 1 ] && grep -q '^docker compose build --quiet \[tag=$SHA_A\]$' '$TMP/log'"
check "deploy passes: the build gets the short SHA as DEPLOY_SHA, for the open-tab version check" \
  grep -q "^build arg DEPLOY_SHA=${SHA_A:0:12}$" "$TMP/log"
check "deploy passes: started without building or pulling" ups_never_build
check "deploy passes: last-good-sha is the SHA" bash -c "[ \"\$(cat '$INST/opt/last-good-sha')\" = '$SHA_A' ]"
check "deploy passes: .env has the tag and no registry" \
  bash -c "grep -qx 'IMAGE_TAG=$SHA_A' '$INST/opt/.env' && ! grep -q 'ECR_REGISTRY' '$INST/opt/.env'"
check "deploy passes: .env carries the proxy's domain and the production CA from app.env.ec2" bash -c "
  grep -qx 'SITE_DOMAIN=therabrief.oz-ai.click' '$INST/opt/.env' &&
  grep -qx 'ACME_CA=https://acme-v02.api.letsencrypt.org/directory' '$INST/opt/.env'"
check "deploy passes: the proxy is one of the services built and started with the others" bash -c "
  grep -q '^readonly SERVICES=(records appointments ai frontend proxy)$' '$DEPLOY/instance-deploy.sh'"
check "deploy passes: the release is kept for rollback" bash -c "
  cmp -s '$INST/opt/docker-compose.yml' '$INST/opt/good/docker-compose.yml' && cmp -s '$INST/opt/.env' '$INST/opt/good/.env' &&
  cmp -s '$INST/etc/app.env' '$INST/etc/app.env.good'"
check "deploy passes: compose file and app.env come from the checkout" bash -c "
  cmp -s '$REPO/docker-compose.yml' '$INST/opt/docker-compose.yml' && grep -qx 'AUTH_ISSUER=therabrief-dev' '$INST/etc/app.env'"
check "app.env and its rollback copy are mode 600" bash -c "$(declare -f mode_600); mode_600 '$INST/etc/app.env' && mode_600 '$INST/etc/app.env.good'"
check "app.env gets the secret and the bucket" \
  bash -c "grep -qx 'DEV_JWT_SECRET=$FAKE_SECRET' '$INST/etc/app.env' && grep -qx 'FILES_BUCKET=therabrief-files-$ACCT-us-east-1' '$INST/etc/app.env'"
check "instance-deploy never prints the secret or the deploy-check token" no_secret_or_token
check "app.env gets the three app secret keys" bash -c "
  grep -qx 'SUMMARY_SERVICE_SECRET=$FAKE_SERVICE_SECRET' '$INST/etc/app.env' &&
  grep -qx 'LANGFUSE_PUBLIC_KEY=$FAKE_PK' '$INST/etc/app.env' && grep -qx 'LANGFUSE_SECRET_KEY=$FAKE_SK' '$INST/etc/app.env'"
check "instance-deploy never prints the account id" bash -c "! grep -q '$ACCT' '$TMP/out'"

# Docker COPY keeps the checkout's file modes and the containers run as non-root users. The old file
# stands for one an earlier deploy left at 600, which git does not rewrite.
checkout_is_readable() {
  [ -z "$(find "$INST/opt/src" \( -type d ! -perm -o=rx \) -o \( -type f ! -perm -o=r \))" ]
}
inst_new
(umask 077 && mkdir -p "$INST/opt/src/old" && : >"$INST/opt/src/old/main.py")
inst_deploy "$SHA_A"
check "the checkout is readable by others, also files left by an earlier deploy" checkout_is_readable
check "app.env stays mode 600 when the checkout is made readable" mode_600 "$INST/etc/app.env"

# Refusals before the release: the running release (A) is left exactly as it is.
before=$(release_state)
FAKE_GIT_FETCH_FAIL=1 inst_deploy "$SHA_B"
check "fetch fails, so nothing changes" refused_untouched "git fetch of main failed"
FAKE_GIT_HEAD=$OLD inst_deploy "$SHA_B"
check "wrong SHA is refused: the checkout is at another commit" refused_untouched "the checkout is not at"
inst_deploy "$SHA_UNKNOWN"
check "wrong SHA is refused: the remote does not have it" refused_untouched "is not on main"
inst_deploy "abc123"
check "wrong SHA is refused: not a full SHA, before any git call" \
  bash -c "$(declare -f refused_untouched release_state); before='$before' rc=$rc INST='$INST' TMP='$TMP'
    refused_untouched 'not a full commit SHA' && ! grep -q '^git ' '$TMP/log'"
inst_deploy "$SHA_OFF"
check "SHA not on the allowed branch is refused" \
  bash -c "$(declare -f refused_untouched release_state); before='$before' rc=$rc INST='$INST' TMP='$TMP'
    refused_untouched 'is not on main' && ! grep -q ' checkout ' '$TMP/log'"
FAKE_FREE_GB=4 inst_deploy "$SHA_B"
check "disk low, so it stops before building" \
  bash -c "$(declare -f refused_untouched release_state); before='$before' rc=$rc INST='$INST' TMP='$TMP'
    refused_untouched 'only 4 GB free, at least 5 GB needed' && ! grep -q '^git ' '$TMP/log'"
# A missing or incomplete app secret: refused before the release, naming what is wrong.
# app_refused NAME SECRET_VALUE MESSAGE
app_refused() {
  FAKE_APP_SECRET=$2 inst_deploy "$SHA_B"
  local ok=0
  [ "$rc" -eq 1 ] && grep -q "$3" "$TMP/out" && grep -q 'nothing changed' "$TMP/out" &&
    [ "$(release_state)" = "$before" ] && ! grep -q '^docker ' "$TMP/log" && no_secret_or_token &&
    ! grep -Fq -e "$ACCT" -e 'typed-value' "$TMP/out" && ok=1
  check "app secret $1: refused, nothing changed" [ "$ok" -eq 1 ]
}
app_refused "that cannot be read" missing "cannot read the secret therabrief/dev/app-secrets"
app_refused "that is not JSON" "typed-value" "is not a JSON object"
app_refused "that is not an object" '["typed-value"]' "is not a JSON object"
app_refused "without the service secret" '{"LANGFUSE_PUBLIC_KEY":"a","LANGFUSE_SECRET_KEY":"b"}' "SUMMARY_SERVICE_SECRET is missing"
app_refused "without the public key" "{\"SUMMARY_SERVICE_SECRET\":\"$FAKE_SERVICE_SECRET\",\"HANDBOOK_SERVICE_SECRET\":\"$FAKE_HANDBOOK_SECRET\",\"LANGFUSE_SECRET_KEY\":\"b\"}" "LANGFUSE_PUBLIC_KEY is missing"
app_refused "without the secret key" "{\"SUMMARY_SERVICE_SECRET\":\"$FAKE_SERVICE_SECRET\",\"HANDBOOK_SERVICE_SECRET\":\"$FAKE_HANDBOOK_SECRET\",\"LANGFUSE_PUBLIC_KEY\":\"a\"}" "LANGFUSE_SECRET_KEY is missing"
app_refused "without the handbook secret" "{\"SUMMARY_SERVICE_SECRET\":\"$FAKE_SERVICE_SECRET\",\"LANGFUSE_PUBLIC_KEY\":\"a\",\"LANGFUSE_SECRET_KEY\":\"b\"}" "HANDBOOK_SERVICE_SECRET is missing"
app_refused "a short handbook secret" "{\"SUMMARY_SERVICE_SECRET\":\"$FAKE_SERVICE_SECRET\",\"HANDBOOK_SERVICE_SECRET\":\"short\",\"LANGFUSE_PUBLIC_KEY\":\"a\",\"LANGFUSE_SECRET_KEY\":\"b\"}" "HANDBOOK_SERVICE_SECRET is shorter than 32"
app_refused "with an empty key" "$(app_json "$FAKE_SERVICE_SECRET" "" b)" "LANGFUSE_PUBLIC_KEY is missing"
app_refused "with a value that would break the env file" "$(app_json "$FAKE_SERVICE_SECRET" 'typed-value\nAPP_ENV=x' b)" "LANGFUSE_PUBLIC_KEY is missing or has characters"
app_refused "with a short service secret" "$(app_json typed-value a b)" "SUMMARY_SERVICE_SECRET is shorter than 32"
check "after every refusal, last-good-sha is still the running release" bash -c "[ \"\$(cat '$INST/opt/last-good-sha')\" = '$SHA_A' ]"

FAKE_BUILD_FAIL=1 inst_deploy "$SHA_B"
check "build fails, so the previous release comes back" bash -c "
  [ $rc -eq 1 ] && grep -q '^ROLLED BACK to ${SHA_A:0:12}' '$TMP/out' && grep -qx 'IMAGE_TAG=$SHA_A' '$INST/opt/.env' &&
  [ \"\$(cat '$INST/opt/last-good-sha')\" = '$SHA_A' ] && tail -n 5 '$TMP/log' | grep -q 'compose up .*\[tag=$SHA_A\]'"
check "rollback never builds: after a failed build" \
  bash -c "[ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 1 ] && grep -q '^docker compose build --quiet \[tag=$SHA_B\]$' '$TMP/log'"
check "rollback never builds: every start is --no-build --pull never" ups_never_build

FAKE_PRESENT="$SHA_B local" inst_deploy "$SHA_B" "$SHA_B"
check "failed deploy check: rolled back, exit 1" bash -c "[ $rc -eq 1 ] && grep -q '^ROLLED BACK to ${SHA_A:0:12}' '$TMP/out'"
check "failed deploy check: the previous release runs again" \
  bash -c "grep -qx 'IMAGE_TAG=$SHA_A' '$INST/opt/.env' && tail -n 5 '$TMP/log' | grep -q 'compose up .*\[tag=$SHA_A\]'"
check "rollback never builds: after a failed deploy check" bash -c "[ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 0 ]"
check "failed deploy check: last-good-sha unchanged" bash -c "[ \"\$(cat '$INST/opt/last-good-sha')\" = '$SHA_A' ]"
check "failed deploy check: no image is removed" bash -c "! grep -q 'image rm' '$TMP/log'"
check "rollback never prints the secret or the deploy-check token" no_secret_or_token

FAKE_PRESENT="$SHA_C local" inst_deploy "$SHA_C"
check "images already present, so the build is skipped" \
  bash -c "[ $rc -eq 0 ] && grep -q 'build skipped' '$TMP/out' && [ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 0 ]"

inst_deploy "$SHA_B" all
check "rollback that fails too: ROLLBACK FAILED, exit 2" bash -c "[ $rc -eq 2 ] && grep -q '^ROLLBACK FAILED' '$TMP/out'"

inst_new
inst_deploy "$SHA_A"
FAKE_IMAGES="records $SHA_A
records $SHA_B
records $OLD
ai $OLD
other $OLD
someone/records $OLD" inst_deploy "$SHA_B"
check "old images removed and cache pruned: other tags of the 4 services are removed" \
  bash -c "grep -q 'image rm records:$OLD' '$TMP/log' && grep -q 'image rm ai:$OLD' '$TMP/log'"
check "old images removed and cache pruned: the current and the previous SHA are kept" \
  bash -c "! grep -Eq 'image rm .*:($SHA_A|$SHA_B)' '$TMP/log'"
check "old images removed and cache pruned: other images are left alone" \
  bash -c "! grep -Eq 'image rm (other|someone/records):' '$TMP/log'"
check "old images removed and cache pruned: build cache trimmed to the configured size" \
  grep -q '^docker builder prune -f --keep-storage 3GB' "$TMP/log"

# --- 7b. Stage D PR 2 (decision 57): the db secret, the ai-only env file, the profile and ai's /ready ---------
# The release's RAG_STORE decides: memory (the rollback of decision 58) never reads the db secret and starts
# no db; postgres needs the db secret (26-db-secret.sh), refuses the deploy before any change if it is missing or
# bad, and writes the db env file, the ai-only env file and the profile.
DBENV="$INST/etc/db.env" AIENV="$INST/etc/ai-db.env"
no_db_value() {
  ! grep -Fq -e "$FAKE_AI_DB_PASSWORD" -e "$FAKE_PG_PASSWORD" -e "$FAKE_HASH_KEY" -e 'postgresql://' "$TMP/out"
}
no_db_value_in_app_env() {
  ! grep -Eq '^(DATABASE_URL|RAG_HASH_KEY|AI_DB_PASSWORD|POSTGRES_PASSWORD)=' "$INST/etc/app.env" &&
    ! grep -Fq -e "$FAKE_AI_DB_PASSWORD" -e "$FAKE_PG_PASSWORD" -e "$FAKE_HASH_KEY" -e 'postgresql://' "$INST/etc/app.env"
}
check "app.env.ec2: RAG_STORE is postgres (decision 58) and migrations are tried 6 times" bash -c "
  grep -qx 'RAG_STORE=postgres' '$DEPLOY/app.env.ec2' && grep -qx 'DATABASE_MIGRATE_ATTEMPTS=6' '$DEPLOY/app.env.ec2'"
check "app.env.ec2 names the db roles and database, with the names the init script accepts" bash -c "
  for k in POSTGRES_USER AI_DB_USER AI_DB_NAME; do grep -Eqx \"\$k=[a-z][a-z0-9_]{0,62}\" '$DEPLOY/app.env.ec2' || exit 1; done
  [ \"\$(sed -n 's/^AI_DB_USER=//p' '$DEPLOY/app.env.ec2')\" != \"\$(sed -n 's/^POSTGRES_USER=//p' '$DEPLOY/app.env.ec2')\" ]"
check "app.env.ec2 holds no DATABASE_URL, RAG_HASH_KEY or db password" bash -c "
  ! grep -Eq '^(DATABASE_URL|RAG_HASH_KEY|AI_DB_PASSWORD|POSTGRES_PASSWORD)=' '$DEPLOY/app.env.ec2'"
check "the db image instance-deploy checks is the compose default (a stable tag, not the SHA)" bash -c "
  grep -q 'image: therabrief-db:\${DB_IMAGE_TAG:-local}' '$REPO/docker-compose.yml' &&
  grep -q '^readonly DB_IMAGE=therabrief-db:local$' '$DEPLOY/instance-deploy.sh'"
check "/ready stays off Caddy: the proxy only reaches the frontend" bash -c "
  ! grep -Eq 'ready|ai:|8003' '$DEPLOY/caddy/Caddyfile' && grep -q 'reverse_proxy frontend:3000' '$DEPLOY/caddy/Caddyfile'"

# The ai-only env file in Compose: only ai reads AI_DB_ENV_FILE; its default is a tracked file with no setting in
# it, so local runs and CI need nothing extra. No env_file `required:` or `path:` (that needs Compose 2.24).
AI_DEFAULT="$DEPLOY/postgres/ai-db.env.empty"
check "compose: only ai reads AI_DB_ENV_FILE, and its default is the tracked empty file" bash -c "
  [ \"\$(grep -c 'AI_DB_ENV_FILE' '$REPO/docker-compose.yml')\" -eq 1 ] &&
  sed -nE '/^  ai:/,/^  [a-z0-9_-]+:$/p' '$REPO/docker-compose.yml' | grep -qxF '      - \${AI_DB_ENV_FILE:-deploy/postgres/ai-db.env.empty}'"
check "the default ai env file exists and sets nothing" bash -c "
  [ -f '$AI_DEFAULT' ] && ! grep -Eq '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=' '$AI_DEFAULT'"
check "compose: no env_file uses path: or required: (Compose 2.24 or later only)" bash -c "
  ! grep -Eq '^[[:space:]]+- path:|^[[:space:]]+path:' '$REPO/docker-compose.yml'"
cat >"$TMP/env_of.py" <<'PY'
# env_of.py CONFIG_JSON: exits 0 when ai has DATABASE_URL and RAG_HASH_KEY (or neither, with "none") and no other
# service has either.
import json, sys
services = json.load(open(sys.argv[1]))["services"]
want = sys.argv[2]
keys = ("DATABASE_URL", "RAG_HASH_KEY")
env = {name: (svc.get("environment") or {}) for name, svc in services.items()}
others_clean = all(key not in env[name] for name in env if name != "ai" for key in keys)
ai_ok = all(key in env["ai"] for key in keys) if want == "both" else all(key not in env["ai"] for key in keys)
sys.exit(0 if others_clean and ai_ok else 1)
PY
if PATH=$REAL_PATH docker compose version >/dev/null 2>&1; then
  printf 'DATABASE_URL=postgresql://u:p@db:5432/d\nRAG_HASH_KEY=%s\n' "$(printf 'k%.0s' {1..32})" >"$TMP/ai-db.env"
  check "docker compose config, no profile, no ai env file: the default works and no service gets the db values" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example docker compose config --format json >'$TMP/cfg1.json' 2>&1 &&
    python3 '$TMP/env_of.py' '$TMP/cfg1.json' none"
  check "docker compose config, no profile, with the ai env file: only ai gets DATABASE_URL and RAG_HASH_KEY" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example AI_DB_ENV_FILE='$TMP/ai-db.env' docker compose config --format json >'$TMP/cfg2.json' 2>&1 &&
    python3 '$TMP/env_of.py' '$TMP/cfg2.json' both"
  check "docker compose config, --profile rag-db, no ai env file: the default works, db and ai have no db URL" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example DB_ENV_FILE=deploy/postgres/db.env.example \
      docker compose --profile rag-db config --format json >'$TMP/cfg3.json' 2>&1 &&
    python3 '$TMP/env_of.py' '$TMP/cfg3.json' none"
  check "docker compose config, --profile rag-db, with the ai env file: only ai gets them (not db, records, frontend)" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example DB_ENV_FILE=deploy/postgres/db.env.example AI_DB_ENV_FILE='$TMP/ai-db.env' \
      docker compose --profile rag-db config --format json >'$TMP/cfg4.json' 2>&1 &&
    python3 '$TMP/env_of.py' '$TMP/cfg4.json' both && python3 -c 'import json,sys; sys.exit(0 if \"db\" in json.load(open(sys.argv[1]))[\"services\"] else 1)' '$TMP/cfg4.json'"
else
  echo "skip - docker compose config for the ai env file: no real docker here"
fi

# memory: the db secret is never read (it may not exist yet); ai-db.env exists but is empty; no db.env.
inst_new
FAKE_RAG_STORE=memory FAKE_DB_SECRET=missing inst_deploy "$SHA_A"
check "memory: deploys, and the db secret is never read" bash -c "
  [ $rc -eq 0 ] && grep -q '^deployed $SHA_A$' '$TMP/out' && ! grep -q 'db-secrets' '$TMP/log'"
check "memory: no profile and no db env file in .env, no db.env written" bash -c "
  ! grep -Eq '^(COMPOSE_PROFILES|DB_ENV_FILE)=' '$INST/opt/.env' && [ ! -e '$DBENV' ] && [ ! -e '$DBENV.good' ]"
check "memory: .env points AI_DB_ENV_FILE at ai-db.env, which is empty, mode 600, and kept for rollback" bash -c "
  $(declare -f mode_600); grep -qx 'AI_DB_ENV_FILE=$AIENV' '$INST/opt/.env' && [ -f '$AIENV' ] && [ ! -s '$AIENV' ] &&
  mode_600 '$AIENV' && cmp -s '$AIENV' '$AIENV.good'"
check "memory: app.env has no DATABASE_URL, RAG_HASH_KEY or db password" no_db_value_in_app_env
check "memory: built without the profile, with the ai env file" grep -qx "build profiles= db_env= ai_db_env=$AIENV" "$TMP/log"
FAKE_RAG_STORE=memory inst_deploy "$SHA_B"
check "memory: a db secret that exists is still never read, and nothing db-related is written" bash -c "
  [ $rc -eq 0 ] && ! grep -q 'db-secrets' '$TMP/log' && [ ! -s '$AIENV' ] && [ ! -e '$DBENV' ]"

# The deploy check: ai's /ready is its own request from the records container, with no token.
ready_line() { grep '^docker compose exec' "$TMP/log" | grep -F 'http://ai:8003/ready'; }
check "deploy check asks ai /ready (AI_URL from app.env) in its own request" bash -c "
  $(declare -f ready_line); TMP='$TMP'; [ \"\$(ready_line | wc -l)\" -eq 1 ] && ready_line | grep -q 'exec -T records '"
check "deploy check: the /ready request has no token and no Authorization header" bash -c "
  $(declare -f ready_line); TMP='$TMP'; ! ready_line | grep -Eq 'TOKEN|Authorization'"
check "deploy check: /ready is not in the token loop" bash -c "
  ! grep '^docker compose exec' '$TMP/log' | grep 'Authorization' | grep -q '/ready'"
check "deploy check prints the /ready status" grep -qx 'http://ai:8003/ready 200' "$TMP/out"
# Every answer that is not 200 fails the check: the deploy rolls back (images present, so nothing is built).
for answer in 503 404 TimeoutError ConnectionRefusedError; do
  FAKE_PRESENT="$SHA_C local" FAKE_READY_BAD_TAG="$SHA_C" FAKE_READY_ANSWER=$answer inst_deploy "$SHA_C"
  check "/ready answers $answer: the deploy check fails and the previous release comes back, nothing built or removed" bash -c "
    [ $rc -eq 1 ] && grep -q 'http://ai:8003/ready $answer' '$TMP/out' && grep -q '^ROLLED BACK to ${SHA_B:0:12}' '$TMP/out' &&
    grep -qx 'IMAGE_TAG=$SHA_B' '$INST/opt/.env' && [ \"\$(cat '$INST/opt/last-good-sha')\" = '$SHA_B' ] &&
    [ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 0 ] && ! grep -q 'image rm' '$TMP/log'"
done
for answer in 503 404 TimeoutError ConnectionRefusedError; do
  inst_new
  FAKE_READY_BAD_TAG="$SHA_A" FAKE_READY_ANSWER=$answer inst_deploy "$SHA_A"
  check "/ready answers $answer on the first deploy: failed, nothing to roll back to" bash -c "
    [ $rc -eq 1 ] && grep -q 'nothing to roll back to' '$TMP/out' && [ ! -e '$INST/opt/last-good-sha' ]"
done
# A release without AI_URL: the check names it and makes no /ready request; the rollback (with AI_URL) checks /ready.
inst_new
inst_deploy "$SHA_A"
FAKE_DROP_KEY=AI_URL FAKE_PRESENT="$SHA_B" inst_deploy "$SHA_B"
check "a release without AI_URL: the check fails with 'AI_URL is missing' before any /ready request, and rolls back" bash -c "
  $(declare -f ready_line); TMP='$TMP'
  [ $rc -eq 1 ] && grep -q 'AI_URL is missing' '$TMP/out' && ! grep -q '^http:///ready' '$TMP/out' &&
  grep -q '^ROLLED BACK to ${SHA_A:0:12}' '$TMP/out' && [ \"\$(ready_line | wc -l)\" -eq 1 ]"

# The /ready snippet itself, run here with python3 against a local server: 200 passes; 404, 503, a refused
# connection and no answer within the timeout fail. Nothing leaves this machine.
sed -n "/^  ready_py=\$(cat <<'PY'\$/,/^PY\$/p" "$DEPLOY/instance-deploy.sh" | sed '1d;$d' >"$TMP/ready.py"
cat >"$TMP/ready_server.py" <<'PY'
import http.server, socket, subprocess, sys, threading, time
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/slow/ready":
            time.sleep(3)
        code = {"/ok/ready": 200, "/missing/ready": 404, "/down/ready": 503, "/slow/ready": 200, "/login/ready": 401}[self.path]
        self.send_response(code)
        self.end_headers()
    def log_message(self, *args):
        pass
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_address[1]}"
closed = socket.socket()
closed.bind(("127.0.0.1", 0))
refused = f"http://127.0.0.1:{closed.getsockname()[1]}"
closed.close()
wanted = {"401": "401", "open": "401"}  # the Cognito deploy check asks for a refusal
cases = {"401": (base + "/login", 0, "401"), "open": (base + "/ok", 1, "200"), "ok": (base + "/ok", 0, "200"), "404": (base + "/missing", 1, "404"), "503": (base + "/down", 1, "503"),
         "timeout": (base + "/slow", 1, "TimeoutError"), "refused": (refused, 1, "ConnectionRefusedError")}
for name, (url, want_rc, want_status) in cases.items():
    done = subprocess.run([sys.executable, sys.argv[1], "1", url + "/ready", wanted.get(name, "200")], capture_output=True, text=True, timeout=20)
    ok = done.returncode == want_rc and done.stdout.strip() == f"{url}/ready {want_status}" and not done.stderr
    print(f"{name} {'pass' if ok else 'fail'}")
PY
python3 "$TMP/ready_server.py" "$TMP/ready.py" >"$TMP/ready.results" 2>&1
check "the /ready snippet was found in instance-deploy.sh" bash -c "[ -s '$TMP/ready.py' ] && grep -q 'urlopen' '$TMP/ready.py'"
for case in ok 404 503 timeout refused 401 open; do
  check "the /ready snippet, against a local server: $case gives the right status and exit code" grep -qx "$case pass" "$TMP/ready.results"
done

# postgres: a missing, unreadable or bad db secret refuses the deploy before anything changes.
inst_new
inst_deploy "$SHA_A"
before=$(release_state)
pg_refused() { # NAME DB_SECRET MESSAGE
  FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$2 inst_deploy "$SHA_B"
  local ok=0
  [ "$rc" -eq 1 ] && grep -q "$3" "$TMP/out" && grep -q 'nothing changed' "$TMP/out" &&
    [ "$(release_state)" = "$before" ] && ! grep -q '^docker ' "$TMP/log" && no_secret_or_token && no_db_value &&
    ! grep -Fq -e "$ACCT" -e 'typed-value' "$TMP/out" && ok=1
  check "postgres, db secret $1: refused before any change" [ "$ok" -eq 1 ]
}
pg_refused "that does not exist or cannot be read (before 26-db-secret.sh runs)" missing \
  "cannot read the secret therabrief/dev/db-secrets: create it (deploy/26-db-secret.sh)"
pg_refused "that is not JSON" "typed-value" "the secret therabrief/dev/db-secrets is not a JSON object"
pg_refused "that is not an object" '["typed-value"]' "the secret therabrief/dev/db-secrets is not a JSON object"
for key in AI_DB_PASSWORD POSTGRES_PASSWORD RAG_HASH_KEY; do
  pg_refused "without $key" "$(db_json "$key")" "$key is missing"
  pg_refused "with a short $key" "$(db_json "" "$key" '"short"')" "$key is shorter than 32"
  pg_refused "with $key not a string" "$(db_json "" "$key" 12345678901234567890123456789012345)" "$key is missing or has characters"
done
pg_refused "with a value that would break the env file" \
  "$(db_json "" RAG_HASH_KEY "\"typed-value\\nAPP_ENV=x$(printf 'z%.0s' {1..32})\"")" "RAG_HASH_KEY is missing or has characters"
FAKE_RAG_STORE=bogus inst_deploy "$SHA_B"
check "a RAG_STORE that is neither memory nor postgres is refused before any change" bash -c "
  [ $rc -eq 1 ] && grep -q 'RAG_STORE' '$TMP/out' && grep -q 'nothing changed' '$TMP/out' && ! grep -q '^docker ' '$TMP/log'"

# postgres with a good db secret: db.env, ai-db.env (DATABASE_URL, RAG_HASH_KEY), the profile; nothing printed.
FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK inst_deploy "$SHA_B"
check "postgres: deploys" bash -c "[ $rc -eq 0 ] && grep -q '^deployed $SHA_B$' '$TMP/out'"
check "postgres: ai-db.env has DATABASE_URL (host db, the app role) and RAG_HASH_KEY, nothing else, mode 600" bash -c "
  $(declare -f mode_600); mode_600 '$AIENV' && [ \"\$(cut -d= -f1 '$AIENV' | sort | tr '\n' ' ')\" = 'DATABASE_URL RAG_HASH_KEY ' ] &&
  grep -qx 'DATABASE_URL=postgresql://therabrief_ai:$FAKE_AI_DB_PASSWORD@db:5432/therabrief_ai' '$AIENV' &&
  grep -qx 'RAG_HASH_KEY=$FAKE_HASH_KEY' '$AIENV'"
check "postgres: app.env (read by all four app containers) holds no db value at all" no_db_value_in_app_env
check "postgres: db.env has the db container's five settings and nothing else, mode 600" bash -c "
  $(declare -f mode_600); mode_600 '$DBENV' && [ \"\$(cut -d= -f1 '$DBENV' | sort | tr '\n' ' ')\" = 'AI_DB_NAME AI_DB_PASSWORD AI_DB_USER POSTGRES_PASSWORD POSTGRES_USER ' ] &&
  grep -qx 'POSTGRES_PASSWORD=$FAKE_PG_PASSWORD' '$DBENV' && grep -qx 'AI_DB_PASSWORD=$FAKE_AI_DB_PASSWORD' '$DBENV' &&
  grep -qx 'POSTGRES_USER=pgadmin' '$DBENV' && grep -qx 'AI_DB_USER=therabrief_ai' '$DBENV' && grep -qx 'AI_DB_NAME=therabrief_ai' '$DBENV' &&
  ! grep -q 'RAG_HASH_KEY' '$DBENV'"
check "postgres: .env has COMPOSE_PROFILES=rag-db, DB_ENV_FILE and AI_DB_ENV_FILE" bash -c "
  grep -qx 'COMPOSE_PROFILES=rag-db' '$INST/opt/.env' && grep -qx 'DB_ENV_FILE=$DBENV' '$INST/opt/.env' &&
  grep -qx 'AI_DB_ENV_FILE=$AIENV' '$INST/opt/.env'"
check "postgres: built with the profile and both env files" grep -qx "build profiles=rag-db db_env=$DBENV ai_db_env=$AIENV" "$TMP/log"
check "postgres: db.env and ai-db.env are kept for rollback, mode 600" bash -c "
  $(declare -f mode_600); cmp -s '$DBENV' '$DBENV.good' && mode_600 '$DBENV.good' && cmp -s '$AIENV' '$AIENV.good' && mode_600 '$AIENV.good'"
check "postgres: the db secret is read once, from its own secret" bash -c "
  [ \"\$(grep -c '^secretsmanager get-secret-value --secret-id therabrief/dev/db-secrets ' '$TMP/log')\" -eq 1 ]"
check "postgres: no secret, db value or URL printed" bash -c "
  $(declare -f no_secret_or_token no_db_value); FAKE_SECRET='$FAKE_SECRET' FAKE_TOKEN='$FAKE_TOKEN' FAKE_SERVICE_SECRET='$FAKE_SERVICE_SECRET' \
  FAKE_PK='$FAKE_PK' FAKE_SK='$FAKE_SK' FAKE_AI_DB_PASSWORD='$FAKE_AI_DB_PASSWORD' FAKE_PG_PASSWORD='$FAKE_PG_PASSWORD' \
  FAKE_HASH_KEY='$FAKE_HASH_KEY' TMP='$TMP'; no_secret_or_token && no_db_value"
check "postgres: instance-deploy never removes a volume" bash -c "! grep -Eq '^[^#]*(volume (rm|remove|prune)|compose down)' '$DEPLOY/instance-deploy.sh'"

# images_present needs the db image only with the profile.
FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK FAKE_PRESENT="$SHA_C" inst_deploy "$SHA_C"
check "postgres: the SHA images are here but the db image is not, so it builds" bash -c "
  [ $rc -eq 0 ] && [ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 1 ] && grep -q 'image inspect therabrief-db:local' '$TMP/log'"
FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK FAKE_PRESENT="$SHA_C local" inst_deploy "$SHA_C"
check "postgres: every image is here, db image included, so the build is skipped" bash -c "
  [ $rc -eq 0 ] && grep -q 'build skipped' '$TMP/out' && [ \"\$(grep -c '^docker compose build' '$TMP/log')\" -eq 0 ]"

# Rollback restores what the old release had: its .env (profile or none), its db.env (or none), its ai-db.env.
FAKE_RAG_STORE=memory FAKE_PRESENT="$SHA_A" FAKE_BAD_TAG="$SHA_A" inst_deploy "$SHA_A" "$SHA_A"
check "memory release fails after a postgres one: rolled back with the profile, db.env and ai-db.env of the old release" bash -c "
  [ $rc -eq 1 ] && grep -q '^ROLLED BACK to ${SHA_C:0:12}' '$TMP/out' && grep -qx 'COMPOSE_PROFILES=rag-db' '$INST/opt/.env' &&
  cmp -s '$DBENV' '$DBENV.good' && grep -qx 'POSTGRES_PASSWORD=$FAKE_PG_PASSWORD' '$DBENV' &&
  cmp -s '$AIENV' '$AIENV.good' && grep -q '^DATABASE_URL=postgresql://' '$AIENV'"
inst_new
FAKE_RAG_STORE=memory inst_deploy "$SHA_A"
FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK FAKE_PRESENT="$SHA_B local" inst_deploy "$SHA_B" "$SHA_B"
check "postgres release fails after a memory one: rolled back without the profile, db.env or any db value" bash -c "
  [ $rc -eq 1 ] && grep -q '^ROLLED BACK to ${SHA_A:0:12}' '$TMP/out' &&
  ! grep -Eq '^(COMPOSE_PROFILES|DB_ENV_FILE)=' '$INST/opt/.env' && [ ! -e '$DBENV' ] && [ ! -e '$DBENV.good' ] &&
  [ -f '$AIENV' ] && [ ! -s '$AIENV' ] && ! grep -q '^DATABASE_URL=' '$INST/etc/app.env'"
check "postgres rollback never prints a db value" no_db_value
# A release from before PR 2 kept no ai-db.env.good (and its .env has no AI_DB_ENV_FILE): the rollback removes ai-db.env.
inst_new
FAKE_RAG_STORE=memory inst_deploy "$SHA_A"
rm -f "$AIENV.good"
sed -i '/^AI_DB_ENV_FILE=/d' "$INST/opt/good/.env"
FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK FAKE_PRESENT="$SHA_B local" inst_deploy "$SHA_B" "$SHA_B"
check "rollback to a release from before PR 2: no ai-db.env, no db.env, no AI_DB_ENV_FILE" bash -c "
  [ $rc -eq 1 ] && grep -q '^ROLLED BACK to ${SHA_A:0:12}' '$TMP/out' && [ ! -e '$AIENV' ] && [ ! -e '$DBENV' ] &&
  ! grep -Eq '^(AI_DB_ENV_FILE|DB_ENV_FILE|COMPOSE_PROFILES)=' '$INST/opt/.env'"

# remove_old_images never touches the db image (stable tag) or any volume.
inst_new
FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK inst_deploy "$SHA_A"
FAKE_IMAGES="records $OLD
therabrief-db local
therabrief-db $OLD
therabrief-db <none>" FAKE_RAG_STORE=postgres FAKE_DB_SECRET=$FAKE_DB_SECRET_OK inst_deploy "$SHA_B"
check "old images removed: the db image is never removed, whatever its tag" bash -c "
  [ $rc -eq 0 ] && grep -q 'image rm records:$OLD' '$TMP/log' && ! grep -q 'image rm therabrief-db' '$TMP/log' && ! grep -q 'volume' '$TMP/log'"

# Decision 58, the runbook's two directions: back to memory with a new release, then postgres again. The same
# db secret gives the same passwords and hash key, and no step removes a volume or a container.
inst_new
inst_deploy "$SHA_A"
check "the release as committed deploys with postgres: profile rag-db and DATABASE_URL" bash -c "
  [ $rc -eq 0 ] && grep -qx 'COMPOSE_PROFILES=rag-db' '$INST/opt/.env' && grep -q '^DATABASE_URL=postgresql://' '$AIENV'"
cp "$AIENV" "$TMP/ai-db.first"
FAKE_RAG_STORE=memory inst_deploy "$SHA_B"
check "back to memory: no profile, no db.env, an empty ai-db.env, and nothing removes the db or its volume" bash -c "
  [ $rc -eq 0 ] && ! grep -Eq '^(COMPOSE_PROFILES|DB_ENV_FILE)=' '$INST/opt/.env' && [ ! -e '$DBENV' ] && [ ! -e '$DBENV.good' ] &&
  [ -f '$AIENV' ] && [ ! -s '$AIENV' ] && ! grep -Eq '^docker (volume|rm|compose (down|rm))' '$TMP/log'"
inst_deploy "$SHA_C"
check "postgres again: the same ai-db.env as the first time, and the profile is back" bash -c "
  [ $rc -eq 0 ] && grep -qx 'COMPOSE_PROFILES=rag-db' '$INST/opt/.env' && cmp -s '$AIENV' '$TMP/ai-db.first'"

check "app.env and secrets are never printed" bash -c "
  ! grep -Fq -e '$FAKE_SECRET' -e '$FAKE_TOKEN' -e '$FAKE_SERVICE_SECRET' -e '$FAKE_PK' -e '$FAKE_SK' -e '$ACCT' -e 'DEV_JWT_SECRET' -e 'AUTH_ISSUER' -e 'FILES_BUCKET' '$TMP/all-out'"
check "instance-deploy never pulls an image" bash -c "! grep -Eq '^[^#]*docker (compose )?pull' '$DEPLOY/instance-deploy.sh'"

# --- 7c. Cognito (docs/cognito-plan.md, PR 6): the key file, who gets it, and the deploy check without a dev token ---
FAKE_COGNITO_SECRET=$(printf 'k%.0s' {1..40})
export FAKE_COGNITO_SECRET
KEYENV="$INST/etc/records-cognito.env" NOKEY="$INST/etc/no-cognito-key.env"
COMPOSE="$REPO/docker-compose.yml"
give_key() {
  printf 'COGNITO_ACCESS_KEY_ID=AKIA%s\nCOGNITO_SECRET_ACCESS_KEY=%s\n' "$(printf 'X%.0s' {1..16})" "$FAKE_COGNITO_SECRET" >"$KEYENV"
  chmod 600 "$KEYENV"
}
check "named: compose gives the Cognito key file to records only, after app.env" bash -c "
  [ \"\$(grep -c 'RECORDS_COGNITO_ENV_FILE' '$COMPOSE')\" -eq 1 ] &&
  sed -nE '/^  records:/,/^  [a-z0-9_-]+:$/p' '$COMPOSE' | grep -qxF '      - \${RECORDS_COGNITO_ENV_FILE:-deploy/cognito/records-cognito.env.empty}'"
check "the default Cognito env file exists and sets nothing" bash -c "
  [ -f '$DEPLOY/cognito/records-cognito.env.empty' ] && ! grep -Eq '^[A-Za-z_]+=' '$DEPLOY/cognito/records-cognito.env.empty'"
check "named: no container mounts the server's secrets folder" bash -c "! grep -v '^ *#' '$COMPOSE' | grep -q '/etc/therabrief'"
check "named: app.env.ec2 signs in with Cognito: a user pool, an app client, and no Cognito key" bash -c "
  grep -qx 'AUTH_MODE=cognito' '$DEPLOY/app.env.ec2' &&
  grep -Eqx 'AUTH_ISSUER=https://cognito-idp\.us-east-1\.amazonaws\.com/us-east-1_[0-9A-Za-z]+' '$DEPLOY/app.env.ec2' &&
  grep -Eqx 'AUTH_AUDIENCE=[a-z0-9]{20,}' '$DEPLOY/app.env.ec2' && ! grep -q '^COGNITO_.*KEY' '$DEPLOY/app.env.ec2'"
if PATH=$REAL_PATH docker compose version >/dev/null 2>&1; then
  printf 'COGNITO_SECRET_ACCESS_KEY=x\n' >"$TMP/cognito.env"
  check "named: docker compose config gives the key to records and to no other container" bash -c "
    cd '$REPO' && PATH='$REAL_PATH' APP_ENV_FILE=.env.example DB_ENV_FILE=deploy/postgres/db.env.example RECORDS_COGNITO_ENV_FILE='$TMP/cognito.env' \
      docker compose --profile rag-db config --format json >'$TMP/cfg5.json' 2>&1 &&
    python3 -c 'import json,sys; s=json.load(open(sys.argv[1]))[\"services\"]; sys.exit([n for n in s if \"COGNITO_SECRET_ACCESS_KEY\" in (s[n].get(\"environment\") or {})] != [\"records\"])' '$TMP/cfg5.json'"
fi

inst_new
give_key
inst_deploy "$SHA_A"
check "dev mode: a key on the server is given to no container" bash -c "
  [ $rc -eq 0 ] && grep -qx 'RECORDS_COGNITO_ENV_FILE=$NOKEY' '$INST/opt/.env' && [ -f '$NOKEY' ] && [ ! -s '$NOKEY' ]"
check "dev mode: the deploy check still uses the dev token" grep -q 'auth.py --role therapist' "$TMP/log"
cognito_refused() {
  before=$(release_state)
  FAKE_AUTH_MODE=${4:-cognito} FAKE_ISSUER=${3:-} inst_deploy "$SHA_B"
  check "cognito mode, $1: refused, nothing changed" refused_untouched "$2"
}
chmod 644 "$KEYENV"
cognito_refused "a key file others can read" "must be root's own, mode 600"
give_key
echo "APP_ENV=x" >>"$KEYENV"
cognito_refused "a key file with another line" "cognito-server-key.sh"
rm -f "$KEYENV"
cognito_refused "no key file" "cognito-server-key.sh"
give_key
cognito_refused "an issuer that is no user pool" "AUTH_ISSUER" therabrief-dev
cognito_refused "an unknown AUTH_MODE" "AUTH_MODE" "" other

FAKE_PRESENT="$SHA_B local" FAKE_AUTH_MODE=cognito inst_deploy "$SHA_B"
check "cognito mode: deployed, and records gets the key file" bash -c "
  [ $rc -eq 0 ] && grep -qx 'RECORDS_COGNITO_ENV_FILE=$KEYENV' '$INST/opt/.env'"
check "named: cognito mode mints no dev token" bash -c "! grep -Eq 'auth.py|TOKEN' '$TMP/log'"
check "cognito mode: both services must answer 401 without a token" \
  grep -q 'http://records:8002/patients http://appointments:8001/slots 401' <(tr '\n' ' ' <"$TMP/log")
check "cognito mode: the check says what the key may do" grep -qx 'cognito: key and pool ok' "$TMP/out"
check "cognito mode: ai's /ready is checked too" grep -qx 'http://ai:8003/ready 200' "$TMP/out"
check "named: the Cognito key is in no output and not in app.env" bash -c "
  ! grep -Fq '$FAKE_COGNITO_SECRET' '$TMP/out' '$TMP/log' '$INST/etc/app.env' '$INST/opt/.env'"
# The switch itself (PR 7): the committed login settings, from a dev release, with and without the key on the server.
inst_new
inst_deploy "$SHA_A"
before=$(release_state)
FAKE_AUTH_MODE=committed inst_deploy "$SHA_B"
check "named: the committed Cognito release without a key on the server: refused, nothing changed" refused_untouched "cognito-server-key.sh"
give_key
FAKE_PRESENT="$SHA_B local" FAKE_AUTH_MODE=committed inst_deploy "$SHA_B"
check "named: the committed Cognito release is deployed once the key is there" bash -c "
  [ $rc -eq 0 ] && grep -qx \"\$(grep '^AUTH_ISSUER=https' '$DEPLOY/app.env.ec2')\" '$INST/etc/app.env' &&
  grep -qx 'RECORDS_COGNITO_ENV_FILE=$KEYENV' '$INST/opt/.env'"
# By hand, when the deploy passed but signing in fails: the cd workflow with the SHA of a dev release.
FAKE_PRESENT="$SHA_A local" inst_deploy "$SHA_A"
check "named: a manual rollback from Cognito to a dev release works, and the key file stays" bash -c "
  [ $rc -eq 0 ] && grep -qx 'AUTH_MODE=dev' '$INST/etc/app.env' && grep -qx 'RECORDS_COGNITO_ENV_FILE=$NOKEY' '$INST/opt/.env' && [ -s '$KEYENV' ]"
# From a good dev release, each failing check brings the dev release back.
for bad in "FAKE_COGNITO_BAD_TAG=$SHA_C" "FAKE_OPEN_TAG=$SHA_C" "FAKE_KEY_LEAK=frontend" "FAKE_KEY_LEAK=ai" "FAKE_KEY_LEAK=appointments" "FAKE_ENV_FAIL=ai"; do
  inst_new
  give_key
  inst_deploy "$SHA_A"
  export "${bad?}"
  FAKE_PRESENT="$SHA_C local" FAKE_AUTH_MODE=cognito inst_deploy "$SHA_C"
  unset "${bad%%=*}"
  check "named: cognito mode with ${bad%="$SHA_C"}: rolled back to the dev release" bash -c "
    [ $rc -eq 1 ] && grep -q '^ROLLED BACK to ${SHA_A:0:12}' '$TMP/out' && grep -qx 'AUTH_MODE=dev' '$INST/etc/app.env' &&
    grep -qx 'RECORDS_COGNITO_ENV_FILE=$NOKEY' '$INST/opt/.env' && ! grep -Fq '$FAKE_COGNITO_SECRET' '$TMP/out'"
  check "the key file survives the rollback (${bad%="$SHA_C"})" [ -s "$KEYENV" ]
done

# --- 8. cd-check.sh: the CD gate, the main-branch check and the run summary -------------------------
ROLE_OK="arn:aws:iam::$ACCT:role/therabrief-github-deploy"
# gate VAR=VALUE...: runs the gate with only these settings; output in $TMP/out, exit code in $rc.
gate() {
  rc=0
  env "$@" bash "$DEPLOY/cd-check.sh" gate >"$TMP/out" 2>&1 || rc=$?
}
gate
check "gate: CD_ENABLED not set: skipped, exit 0" bash -c "[ $rc -eq 0 ] && grep -qx 'enabled=false' '$TMP/out' && grep -q 'CD skipped' '$TMP/out'"
gate CD_ENABLED=false DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1
check "gate: CD_ENABLED=false: skipped, exit 0" bash -c "[ $rc -eq 0 ] && grep -qx 'enabled=false' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_REGION=us-east-1
check "gate: switched on without the role secret: fails" bash -c "[ $rc -ne 0 ] && grep -q 'AWS_DEPLOY_ROLE_ARN' '$TMP/out' && ! grep -q 'enabled=true' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK"
check "gate: switched on without the region: fails" bash -c "[ $rc -ne 0 ] && grep -q 'AWS_REGION' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="arn:aws:iam::$ACCT:role/someone-else" DEPLOY_REGION=us-east-1
check "gate: a role other than therabrief-github-deploy fails, and is not printed" \
  bash -c "[ $rc -ne 0 ] && ! grep -q 'someone-else' '$TMP/out' && ! grep -q '$ACCT' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 GITHUB_REF=refs/heads/main
check "gate: switched on and set up: enabled" bash -c "[ $rc -eq 0 ] && grep -qx 'enabled=true' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 GITHUB_REF=refs/heads/feature
check "gate: a run from another branch fails" bash -c "[ $rc -ne 0 ] && grep -q 'only from main' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 INPUT_SHA="${SHA_A:0:12}"
check "gate: a short sha input is refused" bash -c "[ $rc -ne 0 ] && grep -q 'full 40-character' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 INPUT_SHA="${SHA_A:0:39};"
check "gate: a sha input with shell characters is refused" bash -c "[ $rc -ne 0 ] && grep -q 'full 40-character' '$TMP/out'"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 INPUT_SHA="${SHA_A^^}"
check "gate: an upper-case sha input is refused" bash -c "[ $rc -ne 0 ]"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 INPUT_SHA="$SHA_A"
check "gate: a full sha input is accepted" bash -c "[ $rc -eq 0 ] && grep -qx 'enabled=true' '$TMP/out'"
: >"$TMP/gh-output"
gate CD_ENABLED=true DEPLOY_ROLE_ARN="$ROLE_OK" DEPLOY_REGION=us-east-1 GITHUB_OUTPUT="$TMP/gh-output"
check "gate: writes enabled to GITHUB_OUTPUT in Actions" grep -qx 'enabled=true' "$TMP/gh-output"

# A small repository: one commit on main (also as origin/main), one only on a branch.
GIT_REPO="$TMP/git"
git_q() { git -C "$GIT_REPO" -c user.name=test -c user.email=test@example.invalid -c commit.gpgsign=false "$@" >/dev/null 2>&1; }
mkdir -p "$GIT_REPO"
git_q init -b main
git_q commit --allow-empty -m on-main
git_q update-ref refs/remotes/origin/main HEAD
ON_MAIN=$(git -C "$GIT_REPO" rev-parse HEAD)
git_q checkout -b feature
git_q commit --allow-empty -m off-main
OFF_MAIN=$(git -C "$GIT_REPO" rev-parse HEAD)
on_main() { rc=0; (cd "$GIT_REPO" && bash "$DEPLOY/cd-check.sh" on-main "$1") >"$TMP/out" 2>&1 || rc=$?; }
on_main "$ON_MAIN"
check "on-main: a commit on main is accepted" bash -c "[ $rc -eq 0 ]"
on_main "$OFF_MAIN"
check "on-main: a commit that is not on main is refused" bash -c "[ $rc -ne 0 ] && grep -q 'not on main' '$TMP/out'"
on_main "not-a-sha"
check "on-main: a malformed sha is refused" bash -c "[ $rc -ne 0 ]"

summary() { printf '%s\n' "$2" >"$TMP/deploy.log"; bash "$DEPLOY/cd-check.sh" summary "$1" "$TMP/deploy.log" >"$TMP/out" 2>&1; }
summary "$SHA_A" "deployed $SHA_A"
check "summary: deployed" bash -c "grep -q '${SHA_A:0:12}' '$TMP/out' && grep -q 'deployed' '$TMP/out' && ! grep -q '$SHA_A' '$TMP/out'"
summary "$SHA_B" "ROLLED BACK to ${SHA_A:0:12}: the deploy of ${SHA_B:0:12} failed"
check "summary: rolled back" grep -q 'rolled back' "$TMP/out"
summary "$SHA_B" "ROLLBACK FAILED: nothing healthy is running"
check "summary: rollback failed" grep -q 'rollback failed' "$TMP/out"
rm -f "$TMP/deploy.log"
bash "$DEPLOY/cd-check.sh" summary "$SHA_B" "$TMP/deploy.log" >"$TMP/out" 2>&1
check "summary: no deploy log: not deployed" grep -q 'not deployed' "$TMP/out"

# --- 9. scripts/local/make-env.sh, on a copy of the repository layout ------------------------------
LOCAL="$TMP/local"
mkdir -p "$LOCAL/scripts/local" "$LOCAL"/services/{records-service,appointments-service,ai-service,frontend}
cp "$REPO/scripts/local/make-env.sh" "$LOCAL/scripts/local/"
make_env() { rc=0; bash "$LOCAL/scripts/local/make-env.sh" >"$TMP/out" 2>&1 || rc=$?; }
AI_ENV="$LOCAL/services/ai-service/.env"
make_env
check "make-env gives the local frontend the ai-service URL" \
  grep -qx 'AI_URL=http://localhost:8003' "$LOCAL/services/frontend/.env"
for line in "RECORDS_URL=http://localhost:8002" "APPOINTMENTS_URL=http://localhost:8001" \
  "BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0"; do
  check "make-env: ai-service gets $line" grep -qx "$line" "$AI_ENV"
done
# ai-service refuses to start without RAG_STORE (decision 52): the generated file has it exactly once.
# shellcheck disable=SC2016
check "make-env: ai-service env has exactly one RAG_STORE=memory line and no other RAG_STORE" bash -c '
  [ "$(grep -c "^RAG_STORE=" "$1")" = 1 ] && [ "$(grep -cx "RAG_STORE=memory" "$1")" = 1 ]' _ "$AI_ENV"
# Without a region ai-service makes no Bedrock client, so a local run cannot reach a paid model.
check "make-env: ai-service gets no AWS region" bash -c "[ -f '$AI_ENV' ] && ! grep -q '^AWS_' '$AI_ENV'"
# shellcheck disable=SC2016
check "make-env: one secret in all four files, mode 600, never printed" bash -c '
  secret=$(sed -n "s/^DEV_JWT_SECRET=//p" "$1/services/records-service/.env"); [ ${#secret} -ge 32 ] || exit 1
  for s in records-service appointments-service ai-service frontend; do
    f="$1/services/$s/.env"
    grep -qxF "DEV_JWT_SECRET=$secret" "$f" && [ "$(stat -c %a "$f")" = 600 ] || exit 1
  done
  ! grep -qF -- "$secret" "$2"' _ "$LOCAL" "$TMP/out"
rm -f "$LOCAL"/services/{records-service,appointments-service,frontend}/.env
echo "OWN=1" >"$AI_ENV"
make_env
check "make-env writes nothing when an ai-service .env exists" bash -c "
  [ $rc -ne 0 ] && [ \"\$(cat '$AI_ENV')\" = 'OWN=1' ] && [ ! -e '$LOCAL/services/records-service/.env' ] &&
  [ ! -e '$LOCAL/services/frontend/.env' ]"

echo
if (( failures )); then
  echo "$failures test(s) failed"
  exit 1
fi
echo "all deploy tests passed"
