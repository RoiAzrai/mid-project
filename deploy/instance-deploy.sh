#!/bin/bash
# Runs ON the instance, as root, sent by ssm-deploy.sh through SSM Run Command. Never run it locally.
# SSM stores everything this script prints: it must never print a secret or a token (no set -x).
# If the new release fails (pull, start, deploy check), the last release that passed is restored and
# checked again (docs/m4.4-plan.md, section 5). Exit codes: 0 deployed, 1 failed (rolled back, or
# nothing to roll back to), 2 failed and the rollback failed too.
set -euo pipefail
umask 077

: "${DEPLOY_SHA:?}" "${DEPLOY_REGION:?}" "${SECRET_ID:?}" "${BUCKET_PREFIX:?}"
: "${WAIT_SECONDS:?}" "${CHECK_TIMEOUT_SECONDS:?}"

# SSM runs commands without HOME; Docker needs it to find the ECR credential helper config.
export HOME=/root DOCKER_CONFIG=/root/.docker AWS_REGION="$DEPLOY_REGION"
src=$(cd "$(dirname "$0")" && pwd)
# The folders can be moved for the tests (deploy/tests/test_dry_run.sh); the defaults are the real ones.
app_dir=${APP_DIR:-/opt/therabrief}
etc_dir=${ETC_DIR:-/etc/therabrief}
good_dir=$app_dir/good
install -d -m 755 "$app_dir"
install -d -m 700 "$etc_dir"
cd "$app_dir"

# The account ID comes from the instance role, so it never goes into git.
account=$(aws sts get-caller-identity --query Account --output text)
registry="$account.dkr.ecr.$DEPLOY_REGION.amazonaws.com"
previous=$(cat "$app_dir/last-good-sha" 2>/dev/null || true)

# Writes the new release's files, pulls its images, starts it and checks it.
new_release() {
  echo "1/6 Compose files"
  install -m 600 "$src/docker-compose.yml" "$app_dir/docker-compose.yml"
  printf 'ECR_REGISTRY=%s\nIMAGE_TAG=%s\nAPP_ENV_FILE=%s\n' \
    "$registry" "$DEPLOY_SHA" "$etc_dir/app.env" >"$app_dir/.env"

  echo "2/6 app.env (root only)"
  local tmp secret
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
  start_and_check
}

# Starts the release in $app_dir and runs the deploy check against it.
start_and_check() {
  docker compose up -d --no-build --remove-orphans --wait --wait-timeout "$WAIT_SECONDS"

  echo "4/6 deploy check"
  local token records_url appointments_url check_py
  # A therapist token for the id deploy-check, signed inside the records container. Never printed.
  token=$(docker compose exec -T records /app/.venv/bin/python auth.py --role therapist --sub deploy-check)
  # From the running release's app.env, so a rollback checks the URLs of the release it restored.
  records_url=$(sed -n 's/^RECORDS_URL=//p' "$etc_dir/app.env")
  appointments_url=$(sed -n 's/^APPOINTMENTS_URL=//p' "$etc_dir/app.env")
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
}

# The files of the release that passed, kept so a failed deploy can go back to exactly that release.
save_good() {
  install -d -m 700 "$good_dir"
  install -m 600 "$app_dir/docker-compose.yml" "$good_dir/docker-compose.yml"
  install -m 600 "$app_dir/.env" "$good_dir/.env"
  install -m 600 "$etc_dir/app.env" "$etc_dir/app.env.good"
}

restore_good() {
  install -m 600 "$good_dir/docker-compose.yml" "$app_dir/docker-compose.yml"
  install -m 600 "$good_dir/.env" "$app_dir/.env"
  install -m 600 "$etc_dir/app.env.good" "$etc_dir/app.env"
}

# docker image prune only removes untagged images, so old SHA tags would fill the disk. Removes the
# 4 repositories' local images except the new SHA and the one before it (kept for a quick rollback).
remove_old_images() {
  local repo tag removed=0
  while read -r repo tag; do
    case $repo in
      "$registry/records" | "$registry/appointments" | "$registry/ai" | "$registry/frontend") ;;
      *) continue ;;
    esac
    [[ $tag == "$DEPLOY_SHA" || $tag == "$previous" ]] && continue
    if docker image rm "$repo:$tag" >/dev/null 2>&1; then removed=$((removed + 1)); fi
  done < <(docker image ls --format '{{.Repository}} {{.Tag}}')
  docker image prune -f >/dev/null
  echo "removed $removed old images"
}

# set -e works inside a subshell only when the subshell is not part of a condition.
set +e
(set -e; new_release)
rc=$?
set -e

if (( rc == 0 )); then
  echo "5/6 record the good SHA"
  save_good
  printf '%s\n' "$DEPLOY_SHA" >"$app_dir/last-good-sha"
  echo "6/6 remove old images"
  remove_old_images
  echo "deployed $DEPLOY_SHA"
  exit 0
fi

echo "the deploy of ${DEPLOY_SHA:0:12} failed" >&2
if [[ -z $previous || ! -f $good_dir/docker-compose.yml || ! -f $good_dir/.env || ! -f $etc_dir/app.env.good ]]; then
  echo "first deploy: nothing to roll back to"
  exit 1
fi

echo "rolling back to ${previous:0:12}"
set +e
(set -e; restore_good; start_and_check)
rc=$?
set -e
if (( rc == 0 )); then
  echo "ROLLED BACK to ${previous:0:12}: the deploy of ${DEPLOY_SHA:0:12} failed"
  exit 1
fi
echo "ROLLBACK FAILED: the deploy of ${DEPLOY_SHA:0:12} and the rollback to ${previous:0:12} both failed"
exit 2
