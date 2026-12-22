# shellcheck shell=bash disable=SC2034
# Shared by every script in deploy/. Sourced, never run. See deploy/README.md.
# (SC2034 is off for this file: most names here are used only by the scripts that source it.)
#
# DRY_RUN=1 (the default when DRY_RUN is unset): AWS commands that change something are printed, not
# run. EC2 ones are also sent with --dry-run, which checks the permission and creates nothing. Read-only
# lookups still run. DRY_RUN=0 makes the changes: only a real run says so explicitly.

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  echo "lib.sh is sourced by the other scripts, not run" >&2
  exit 1
fi

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$DEPLOY_DIR/.." && pwd)"

# Fixed names. They must match deploy/iam/*.json and deploy/app.env.ec2 (tests/test_dry_run.sh checks).
readonly REQUIRED_REGION="us-east-1"
readonly PROJECT=therabrief
readonly SG_NAME="therabrief-web"
readonly EIP_NAME="therabrief-eip"
readonly INSTANCE_NAME="RoiAzrai-TheraBrief"
readonly ROLE_NAME="therabrief-ec2"
readonly PROFILE_NAME="therabrief-ec2"
readonly ROLE_POLICY_NAME="therabrief-ec2-app"
readonly SSM_CORE_POLICY_ARN=arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
readonly PATIENTS_TABLE="therabrief-patients"
readonly NOTES_TABLE="therabrief-notes"
readonly NOTES_INDEX="processing-index"
readonly APPOINTMENTS_TABLE="therabrief-appointments"
readonly APPOINTMENTS_INDEX="patient-index"
readonly ACTIONS_TABLE="therabrief-assistant-actions"
readonly ACTIONS_TTL_ATTRIBUTE="expires_at"
readonly -a TABLES=("$PATIENTS_TABLE" "$NOTES_TABLE" "$APPOINTMENTS_TABLE" "$ACTIONS_TABLE")
readonly SECRET_NAME="therabrief/dev/dev-jwt-secret"
readonly APP_SECRET_NAME="therabrief/dev/app-secrets"
# The db passwords and the RAG hash key (26-db-secret.sh, decision 57): made once, never overwritten or read here.
readonly DB_SECRET_NAME="therabrief/dev/db-secrets"
readonly BUCKET_PREFIX="therabrief-files"
readonly PORT_FORWARD_LOCAL_PORT=8080
readonly AMI_PARAM="resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
# GitHub Actions CD (M4.4). Must match deploy/iam/github-*.json and deploy/deploy.ci.env.
readonly GITHUB_ROLE_NAME="therabrief-github-deploy"
readonly GITHUB_POLICY_NAME="therabrief-github-deploy"
readonly OIDC_HOST="token.actions.githubusercontent.com"
readonly OIDC_AUDIENCE="sts.amazonaws.com"
# The one inbound rule open to everyone: port 80, for the certificate and the redirect to https.
readonly OPEN_HTTP_CIDR="0.0.0.0/0"
readonly OPEN_HTTP_LABEL="acme-http-open"

info() { echo "==> $*" >&2; }
warn() { echo "WARNING: $*" >&2; }
die() { echo "ERROR: $*" >&2; exit 1; }
is_dry() { [[ $DRY_RUN == 1 ]]; }

# --- Settings ------------------------------------------------------------------------------------
DEPLOY_ENV="${DEPLOY_ENV:-$DEPLOY_DIR/deploy.env}"
[[ -f $DEPLOY_ENV ]] || die "missing $DEPLOY_ENV: copy deploy/deploy.env.example to deploy/deploy.env and fill it in"
# shellcheck source=/dev/null
source "$DEPLOY_ENV"
DRY_RUN="${DRY_RUN:-1}"

# The EC2 settings (INSTANCE_TYPE, VOLUME_GB, SWAP_MB, COMPOSE_*, BUILDX_*) are checked by 50-ec2.sh, their only
# user, so the CD workflow's deploy/deploy.ci.env needs none of them.
for _key in EXPECTED_ACCOUNT_ID EXPECTED_USER_ARN_SUFFIX AWS_REGION \
  DEPLOY_WAIT_SECONDS DEPLOY_CHECK_TIMEOUT_SECONDS SSM_DEPLOY_TIMEOUT_SECONDS; do
  [[ -n ${!_key:-} ]] || die "$_key is not set in $DEPLOY_ENV"
done
for _key in DEPLOY_WAIT_SECONDS DEPLOY_CHECK_TIMEOUT_SECONDS SSM_DEPLOY_TIMEOUT_SECONDS; do
  [[ ${!_key} =~ ^[0-9]+$ ]] || die "$_key must be a whole number"
done
unset _key
[[ $DRY_RUN == 0 || $DRY_RUN == 1 ]] || die "DRY_RUN must be 0 or 1"
[[ $EXPECTED_ACCOUNT_ID =~ ^[0-9]{12}$ ]] || die "EXPECTED_ACCOUNT_ID must be 12 digits"
[[ $AWS_REGION == "$REQUIRED_REGION" ]] || die "AWS_REGION must be $REQUIRED_REGION"
[[ $EXPECTED_USER_ARN_SUFFIX == :* ]] || die "EXPECTED_USER_ARN_SUFFIX must start with ':' (for example :user/roi)"

# The CLI reads the region from here, so a different profile region cannot be used by mistake.
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=""
BUCKET="$BUCKET_PREFIX-$EXPECTED_ACCOUNT_ID-$AWS_REGION"
OIDC_PROVIDER_ARN="arn:aws:iam::$EXPECTED_ACCOUNT_ID:oidc-provider/$OIDC_HOST"

# site_setting KEY: a value from the committed deploy/app.env.ec2 (the one place SITE_DOMAIN and ACME_CA live).
site_setting() { sed -n "s/^$1=//p" "$DEPLOY_DIR/app.env.ec2"; }

# --- Safety --------------------------------------------------------------------------------------
# Every script calls this first: the right account, the right IAM user, never root.
check_identity() {
  local who account arn
  who=$(aws sts get-caller-identity --query '[Account,Arn]' --output text) || die "cannot read the AWS identity"
  read -r account arn <<<"$who"
  [[ $account == "$EXPECTED_ACCOUNT_ID" ]] || die "wrong AWS account: not EXPECTED_ACCOUNT_ID from deploy.env"
  [[ $arn != *":root" ]] || die "refusing to run as the root user"
  [[ $arn == *"$EXPECTED_USER_ARN_SUFFIX" ]] || die "wrong identity: the ARN must end in $EXPECTED_USER_ARN_SUFFIX"
  if is_dry; then
    info "identity ok, region $AWS_REGION. DRY RUN: nothing will be changed (DRY_RUN=0 for a real run)"
  else
    info "identity ok, region $AWS_REGION"
  fi
}

check_ipv4() {
  local ip=$1 part
  [[ $ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "not an IPv4 address: $ip"
  for part in ${ip//./ }; do
    (( 10#$part <= 255 )) || die "not an IPv4 address: $ip"
  done
}

# --- Running AWS commands ------------------------------------------------------------------------
# run CMD...: runs a command that changes something. Dry run: prints it (and EC2 asks AWS with
# --dry-run). Set NO_EC2_CHECK=1, or use a *DRYRUN* placeholder id, when an input does not exist yet.
run() {
  if ! is_dry; then
    "$@"
    return
  fi
  local arg line="[dry-run]"
  for arg in "$@"; do
    if [[ $arg =~ ^[A-Za-z0-9_./:=,@+%-]+$ ]]; then line+=" $arg"; else line+=" ${arg@Q}"; fi
  done
  echo "$line" >&2
  if [[ $1 == aws && $2 == ec2 && $3 != wait && ${NO_EC2_CHECK:-0} != 1 && "$*" != *DRYRUN* ]]; then
    local err
    if err=$("$@" --dry-run 2>&1); then
      die "EC2 --dry-run did not answer DryRunOperation"
    fi
    [[ $err == *DryRunOperation* ]] || die "EC2 --dry-run refused: $err"
    echo "[dry-run]   EC2 --dry-run: allowed" >&2
  fi
}

# exists PATTERN CMD...: 0 if the read succeeds, 1 if its error matches PATTERN (not found), else stops.
exists() {
  local pattern=$1 errfile rc=0
  shift
  errfile=$(mktemp)
  "$@" >/dev/null 2>"$errfile" || rc=$?
  if (( rc == 0 )); then
    rm -f "$errfile"
    return 0
  fi
  if grep -Eq "$pattern" "$errfile"; then
    rm -f "$errfile"
    return 1
  fi
  cat "$errfile" >&2
  rm -f "$errfile"
  die "AWS call failed: $1 $2 $3"
}

# lookup CMD...: prints a read-only command's output; "None" (nothing found) prints nothing.
lookup() {
  local out
  out=$("$@") || die "AWS call failed: $1 $2 $3"
  [[ $out == None ]] || printf '%s\n' "$out"
}

# --- The app's DynamoDB tables: 20-data.sh creates them, wipe-demo-data.sh deletes and recreates them ---
# DynamoDB tables: pay per request, default AWS-owned encryption key, no deletion protection.
ensure_table() {
  local name=$1
  shift
  if exists ResourceNotFoundException aws dynamodb describe-table --table-name "$name"; then
    info "table $name exists"
    return
  fi
  info "creating table $name"
  run aws dynamodb create-table --table-name "$name" --billing-mode PAY_PER_REQUEST \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$name" "$@" \
    --query TableDescription.TableStatus --output text
  run aws dynamodb wait table-exists --table-name "$name"
}

# wait_table_active TABLE: until the table and every index on it are ACTIVE, for INDEX_WAIT_SECONDS
# (default 600). Real runs only. The AWS CLI has no waiter for indexes, and records-service cannot query
# an index before it is ACTIVE. WAIT_POLL_SECONDS (default 5) is the pause between checks.
wait_table_active() {
  local name=$1 status statuses state ready deadline
  deadline=$((SECONDS + ${INDEX_WAIT_SECONDS:-600}))
  while :; do
    status=$(lookup aws dynamodb describe-table --table-name "$name" --query Table.TableStatus --output text)
    statuses=$(lookup aws dynamodb describe-table --table-name "$name" \
      --query 'Table.GlobalSecondaryIndexes[].IndexStatus' --output text)
    ready=$([[ $status == ACTIVE ]] && echo yes || echo no)
    for state in $statuses; do
      [[ $state == ACTIVE ]] || ready=no
    done
    if [[ $ready == yes ]]; then
      info "table $name and its indexes are ACTIVE"
      return 0
    fi
    (( SECONDS < deadline )) ||
      die "table $name is not ACTIVE after ${INDEX_WAIT_SECONDS:-600} seconds (table $status, indexes: ${statuses:-none}): run this script again later"
    sleep "${WAIT_POLL_SECONDS:-5}"
  done
}

create_patients_table() {
  ensure_table "$PATIENTS_TABLE" \
    --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=patient_id,AttributeType=S \
    --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=patient_id,KeyType=RANGE
}

# R1: the notes sort key is the attribute "sk" (records-service/db.py).
# M7: the sparse index of the notes the recording poller still has work on, keys only.
notes_index_json() {
  printf '%s' "{\"IndexName\":\"$NOTES_INDEX\",\"KeySchema\":[{\"AttributeName\":\"processing\",\"KeyType\":\"HASH\"}],\"Projection\":{\"ProjectionType\":\"KEYS_ONLY\"}}"
}

create_notes_table() {
  ensure_table "$NOTES_TABLE" \
    --attribute-definitions AttributeName=patient_id,AttributeType=S AttributeName=sk,AttributeType=S \
    AttributeName=processing,AttributeType=S \
    --key-schema AttributeName=patient_id,KeyType=HASH AttributeName=sk,KeyType=RANGE \
    --global-secondary-indexes "[$(notes_index_json)]"
}

# A1: keys and the patient index, all attributes copied.
create_appointments_table() {
  ensure_table "$APPOINTMENTS_TABLE" \
    --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=start_time,AttributeType=S \
    AttributeName=patient_id,AttributeType=S \
    --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=start_time,KeyType=RANGE \
    --global-secondary-indexes "[{\"IndexName\":\"$APPOINTMENTS_INDEX\",\"KeySchema\":[{\"AttributeName\":\"patient_id\",\"KeyType\":\"HASH\"},{\"AttributeName\":\"start_time\",\"KeyType\":\"RANGE\"}],\"Projection\":{\"ProjectionType\":\"ALL\"}}]"
}

# enable_ttl TABLE ATTRIBUTE: turns on the time-to-live attribute (epoch seconds) unless it is already on or
# being turned on (DynamoDB refuses a second enable). On a table that does not exist yet (a dry run on an
# empty account) the command is only printed.
enable_ttl() {
  local name=$1 attribute=$2 status=""
  if exists ResourceNotFoundException aws dynamodb describe-table --table-name "$name"; then
    status=$(lookup aws dynamodb describe-time-to-live --table-name "$name" \
      --query TimeToLiveDescription.TimeToLiveStatus --output text)
  fi
  if [[ $status == ENABLED || $status == ENABLING ]]; then
    info "time to live on $name is $status"
    return
  fi
  run aws dynamodb update-time-to-live --table-name "$name" \
    --time-to-live-specification "Enabled=true,AttributeName=$attribute"
}

# Wave 2: the assistant's pending proposals and action log. While a row is pending or confirmed it holds
# the summary text to be saved (params.text, clinical). The text is removed from the row when the proposal
# reaches a final status; a row that expires untouched keeps the text until TTL deletes it, which can lag
# by up to about 48 hours. It holds no patient name, only patient_id. Rows expire through expires_at.
create_actions_table() {
  ensure_table "$ACTIONS_TABLE" \
    --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=proposal_id,AttributeType=S \
    --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=proposal_id,KeyType=RANGE
  enable_ttl "$ACTIONS_TABLE" "$ACTIONS_TTL_ATTRIBUTE"
}

# --- Shared lookups ------------------------------------------------------------------------------
default_vpc_id() {
  lookup aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text
}

sg_id() {
  lookup aws ec2 describe-security-groups \
    --filters "Name=tag:Name,Values=$SG_NAME" "Name=tag:Project,Values=$PROJECT" \
    --query 'SecurityGroups[0].GroupId' --output text
}

# instance_ids STATES: ids of the RoiAzrai-TheraBrief instance in those states (comma separated).
instance_ids() {
  lookup aws ec2 describe-instances \
    --filters "Name=tag:Name,Values=$INSTANCE_NAME" "Name=tag:Project,Values=$PROJECT" \
    "Name=instance-state-name,Values=$1" \
    --query 'Reservations[].Instances[].InstanceId' --output text
}

# Sets EIP_ALLOC, EIP_IP, EIP_ASSOC, EIP_INSTANCE (empty when missing).
load_eip() {
  local out field
  out=$(lookup aws ec2 describe-addresses \
    --filters "Name=tag:Name,Values=$EIP_NAME" "Name=tag:Project,Values=$PROJECT" \
    --query 'Addresses[0].[AllocationId,PublicIp,AssociationId,InstanceId]' --output text)
  read -r EIP_ALLOC EIP_IP EIP_ASSOC EIP_INSTANCE <<<"$out" || true
  for field in EIP_ALLOC EIP_IP EIP_ASSOC EIP_INSTANCE; do
    if [[ ${!field} == None ]]; then printf -v "$field" '%s' ''; fi
  done
}

# Tag arguments in the forms the different services expect.
ec2_tags() { printf 'ResourceType=%s,Tags=[{Key=Project,Value=%s},{Key=Name,Value=%s}]' "$1" "$PROJECT" "$2"; }

# set_owner_ip SG IP: port 443 is open to this one /32 only (the site is HTTPS-only for the owner). Every
# older port-443 rule is removed, and so is an older owner-only port-80 rule (the first releases served
# plain HTTP on port 80 to the owner's /32). The separate open port-80 rule (ensure_open_http) is never
# touched here: it is for the certificate (Let's Encrypt HTTP-01) and the redirect to https.
set_owner_ip() {
  local sg=$1 ip=$2 rules=""
  if [[ $sg != *DRYRUN* ]]; then
    # shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
    rules=$(lookup aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
      --query "SecurityGroupRules[?!IsEgress && ((FromPort==\`443\` && ToPort==\`443\`) || (FromPort==\`80\` && ToPort==\`80\` && CidrIpv4!='$OPEN_HTTP_CIDR'))].SecurityGroupRuleId" --output text)
  fi
  if [[ -n $rules ]]; then
    # shellcheck disable=SC2086 # one word per rule id
    run aws ec2 revoke-security-group-ingress --group-id "$sg" --security-group-rule-ids $rules \
      --query Return --output text
  fi
  run aws ec2 authorize-security-group-ingress --group-id "$sg" \
    --ip-permissions "IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=$ip/32,Description=owner-ip}]" \
    --query Return --output text
}

# ensure_open_http SG: port 80 from anywhere, as its own labelled rule. Caddy needs it to get and renew the
# certificate (the Let's Encrypt HTTP-01 check comes from many addresses) and answers on it with a redirect
# to https only. Added once; an existing one is left alone.
ensure_open_http() {
  local sg=$1 open=""
  if [[ $sg != *DRYRUN* ]]; then
    # shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
    open=$(lookup aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
      --query "SecurityGroupRules[?!IsEgress && FromPort==\`80\` && ToPort==\`80\` && CidrIpv4=='$OPEN_HTTP_CIDR'].SecurityGroupRuleId" --output text)
  fi
  if [[ -n $open ]]; then
    info "the open port-80 rule exists ($OPEN_HTTP_LABEL)"
    return
  fi
  run aws ec2 authorize-security-group-ingress --group-id "$sg" \
    --ip-permissions "IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=$OPEN_HTTP_CIDR,Description=$OPEN_HTTP_LABEL}]" \
    --query Return --output text
}
