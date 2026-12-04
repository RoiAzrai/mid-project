#!/usr/bin/env bash
# Any time (free). Deploys one commit to the instance with SSM Run Command. Usage: ssm-deploy.sh SHA
# docker-compose.yml, deploy/app.env.ec2 and deploy/instance-deploy.sh travel base64-encoded inside
# the command, so the instance needs no repository access. M4.4's CD workflow reuses this script.
# SSM keeps the command and its output: nothing secret is in either.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

[[ $# -eq 1 && $1 =~ ^[0-9a-f]{40}$ ]] || die "usage: $0 <full 40-character commit SHA>"
sha=$1
check_identity

instance=$(instance_ids running)
if [[ -z $instance ]]; then
  is_dry || die "no running $INSTANCE_NAME instance: run 50-ec2.sh first"
  instance="i-DRYRUN"
fi
# The CD workflow's logs are public: GitHub hides the instance id from here on.
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  for id in $instance; do echo "::add-mask::$id"; done
fi
[[ $instance != *[[:space:]]* ]] || die "more than one running $INSTANCE_NAME instance: $instance"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
payload=$(tar -czf - -C "$REPO_ROOT" docker-compose.yml -C "$DEPLOY_DIR" app.env.ec2 instance-deploy.sh | base64 -w0)

# Runs under /bin/sh on the instance. No quotes or backslashes, so it can sit inside JSON as is.
remote="d=\$(mktemp -d) && echo $payload | base64 -d | tar -xz -C \$d && env DEPLOY_SHA=$sha DEPLOY_REGION=$AWS_REGION SECRET_ID=$SECRET_NAME BUCKET_PREFIX=$BUCKET_PREFIX WAIT_SECONDS=$DEPLOY_WAIT_SECONDS CHECK_TIMEOUT_SECONDS=$DEPLOY_CHECK_TIMEOUT_SECONDS bash \$d/instance-deploy.sh; rc=\$?; rm -rf \$d; exit \$rc"
[[ $remote != *[\"\\]* ]] || die "the remote command must not contain quotes or backslashes"
printf '{"commands":["%s"],"executionTimeout":["%s"]}\n' "$remote" "$SSM_DEPLOY_TIMEOUT_SECONDS" >"$work/params.json"

info "deploying ${sha:0:12} to $instance"
command_id=$(run aws ssm send-command --instance-ids "$instance" --document-name AWS-RunShellScript \
  --comment "therabrief deploy ${sha:0:12}" --parameters "file://$work/params.json" \
  --query Command.CommandId --output text)

if is_dry; then
  info "payload files: $(base64 -d <<<"$payload" | tar -tz | tr '\n' ' ')"
  info "dry run: nothing was sent"
  exit 0
fi

deadline=$((SECONDS + SSM_DEPLOY_TIMEOUT_SECONDS + 60))
while :; do
  sleep 5
  status=$(aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
    --query Status --output text 2>/dev/null || echo Pending)
  case $status in
    Success | Failed | Cancelled | TimedOut) break ;;
  esac
  (( SECONDS < deadline )) || die "gave up waiting for command $command_id (last status: $status)"
done

aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
  --query StandardOutputContent --output text
aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
  --query StandardErrorContent --output text >&2
[[ $status == Success ]] || die "deploy of ${sha:0:12} failed ($status)"
info "deployed ${sha:0:12}"
