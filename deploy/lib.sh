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
readonly INSTANCE_NAME="therabrief-app"
readonly ROLE_NAME="therabrief-ec2"
readonly PROFILE_NAME="therabrief-ec2"
readonly ROLE_POLICY_NAME="therabrief-ec2-app"
readonly SSM_CORE_POLICY_ARN=arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
readonly PATIENTS_TABLE="therabrief-patients"
readonly NOTES_TABLE="therabrief-notes"
readonly APPOINTMENTS_TABLE="therabrief-appointments"
readonly APPOINTMENTS_INDEX="patient-index"
readonly -a TABLES=("$PATIENTS_TABLE" "$NOTES_TABLE" "$APPOINTMENTS_TABLE")
readonly -a REPOS=(records appointments ai frontend)
readonly SECRET_NAME="therabrief/dev/dev-jwt-secret"
readonly BUCKET_PREFIX="therabrief-files"
readonly PORT_FORWARD_LOCAL_PORT=8080
readonly AMI_PARAM="resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
# GitHub Actions CD (M4.4). Must match deploy/iam/github-*.json and deploy/deploy.ci.env.
readonly GITHUB_ROLE_NAME="therabrief-github-deploy"
readonly GITHUB_POLICY_NAME="therabrief-github-deploy"
readonly OIDC_HOST="token.actions.githubusercontent.com"
readonly OIDC_AUDIENCE="sts.amazonaws.com"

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

# The EC2 settings (INSTANCE_TYPE, VOLUME_GB, SWAP_MB, COMPOSE_*) are checked by 50-ec2.sh, their only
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
ECR_REGISTRY="$EXPECTED_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"
OIDC_PROVIDER_ARN="arn:aws:iam::$EXPECTED_ACCOUNT_ID:oidc-provider/$OIDC_HOST"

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

# --- Shared lookups ------------------------------------------------------------------------------
default_vpc_id() {
  lookup aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text
}

sg_id() {
  lookup aws ec2 describe-security-groups \
    --filters "Name=tag:Name,Values=$SG_NAME" "Name=tag:Project,Values=$PROJECT" \
    --query 'SecurityGroups[0].GroupId' --output text
}

# instance_ids STATES: ids of the therabrief-app instance in those states (comma separated).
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

# set_owner_ip SG IP: port 80 is open to this one /32 only. Every older port-80 rule is removed.
set_owner_ip() {
  local sg=$1 ip=$2 rules=""
  if [[ $sg != *DRYRUN* ]]; then
    # shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
    rules=$(lookup aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
      --query 'SecurityGroupRules[?!IsEgress && FromPort==`80` && ToPort==`80`].SecurityGroupRuleId' --output text)
  fi
  if [[ -n $rules ]]; then
    # shellcheck disable=SC2086 # one word per rule id
    run aws ec2 revoke-security-group-ingress --group-id "$sg" --security-group-rule-ids $rules \
      --query Return --output text
  fi
  run aws ec2 authorize-security-group-ingress --group-id "$sg" \
    --ip-permissions "IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=$ip/32,Description=owner-ip}]" \
    --query Return --output text
}
