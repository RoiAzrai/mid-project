#!/bin/bash
# Runs ON the instance, as root, sent by ssm-deploy.sh through SSM Run Command. Never run it locally.
# SSM stores everything this script prints: it must never print a secret or a token (no set -x).
set -euo pipefail
umask 077

: "${DEPLOY_SHA:?}" "${DEPLOY_REGION:?}" "${SECRET_ID:?}" "${BUCKET_PREFIX:?}"
: "${WAIT_SECONDS:?}" "${CHECK_TIMEOUT_SECONDS:?}"

# SSM runs commands without HOME; Docker needs it to find the ECR credential helper config.
export HOME=/root DOCKER_CONFIG=/root/.docker AWS_REGION="$DEPLOY_REGION"
src=$(cd "$(dirname "$0")" && pwd)
app_dir=/opt/therabrief
etc_dir=/etc/therabrief
install -d -m 755 "$app_dir"
install -d -m 700 "$etc_dir"
cd "$app_dir"

# The account ID comes from the instance role, so it never goes into git.
account=$(aws sts get-caller-identity --query Account --output text)

echo "1/6 Compose files"
install -m 600 "$src/docker-compose.yml" "$app_dir/docker-compose.yml"
printf 'ECR_REGISTRY=%s\nIMAGE_TAG=%s\nAPP_ENV_FILE=%s\n' \
  "$account.dkr.ecr.$DEPLOY_REGION.amazonaws.com" "$DEPLOY_SHA" "$etc_dir/app.env" >"$app_dir/.env"

echo "2/6 app.env (root only)"
tmp=$(mktemp "$etc_dir/app.env.XXXXXX")
trap 'rm -f "$tmp"' EXIT
secret=$(aws secretsmanager get-secret-value --secret-id "$SECRET_ID" --query SecretString --output text)
(( ${#secret} >= 32 )) || { echo "the DEV_JWT_SECRET secret is shorter than 32 characters" >&2; exit 1; }
{
  cat "$src/app.env.ec2"
  printf '\nFILES_BUCKET=%s\n' "$BUCKET_PREFIX-$account-$DEPLOY_REGION"
  printf 'DEV_JWT_SECRET=%s\n' "$secret"
} >"$tmp"
unset secret
chmod 600 "$tmp"
mv -f "$tmp" "$etc_dir/app.env"
trap - EXIT

echo "3/6 pull and start"
docker compose pull --quiet
docker compose up -d --no-build --remove-orphans --wait --wait-timeout "$WAIT_SECONDS"

echo "4/6 deploy check"
# A therapist token for the id deploy-check, signed inside the records container. Never printed.
token=$(docker compose exec -T records /app/.venv/bin/python auth.py --role therapist --sub deploy-check)
records_url=$(sed -n 's/^RECORDS_URL=//p' "$src/app.env.ec2")
appointments_url=$(sed -n 's/^APPOINTMENTS_URL=//p' "$src/app.env.ec2")
check_py=$(cat <<'PY'
import os, sys, urllib.error, urllib.request
timeout = float(sys.argv[1])
failed = False
for url in sys.argv[2:]:
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + os.environ["TOKEN"]})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = response.status
    except urllib.error.HTTPError as error:
        status = error.code
    except OSError as error:
        status = type(error).__name__
    print(url, status)
    failed = failed or status != 200
sys.exit(1 if failed else 0)
PY
)
TOKEN=$token docker compose exec -T -e TOKEN records /app/.venv/bin/python -c "$check_py" \
  "$CHECK_TIMEOUT_SECONDS" "$records_url/patients" "$appointments_url/slots"
unset token

echo "5/6 record the good SHA"
printf '%s\n' "$DEPLOY_SHA" >"$app_dir/last-good-sha"

echo "6/6 prune dangling images"
docker image prune -f >/dev/null

echo "deployed $DEPLOY_SHA"
