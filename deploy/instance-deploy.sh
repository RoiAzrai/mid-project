#!/bin/bash
# Runs ON the instance, as root, sent by ssm-deploy.sh through SSM Run Command. Never run it locally.
# SSM stores everything this script prints: it must never print a secret or a token (no set -x).
# No registry: the images are built here from the public repository at the exact commit. Before
# anything changes, the commit must be on the allowed branch and the disk must have room; if not,
# nothing is changed. If the new release fails (build, start, deploy check), the last release that
# passed is restored from its images on this disk, never rebuilt, and checked again
# (docs/m4.4-plan.md, section 5). Exit codes: 0 deployed, 1 failed (nothing changed, rolled back,
# or nothing to roll back to), 2 failed and the rollback failed too.
set -euo pipefail
umask 077

: "${DEPLOY_SHA:?}" "${DEPLOY_REGION:?}" "${SECRET_ID:?}" "${APP_SECRET_ID:?}" "${DB_SECRET_ID:?}" "${BUCKET_PREFIX:?}"
: "${WAIT_SECONDS:?}" "${CHECK_TIMEOUT_SECONDS:?}"
: "${REPO_URL:?}" "${DEPLOY_BRANCH:?}" "${MIN_FREE_DISK_GB:?}" "${BUILD_CACHE_KEEP_GB:?}"

# SSM runs commands without HOME; git and Docker need it.
export HOME=/root DOCKER_CONFIG=/root/.docker AWS_REGION="$DEPLOY_REGION"
# The folders can be moved for the tests (deploy/tests/test_dry_run.sh); the defaults are the real ones.
app_dir=${APP_DIR:-/opt/therabrief}
etc_dir=${ETC_DIR:-/etc/therabrief}
good_dir=$app_dir/good
checkout=$app_dir/src
readonly SERVICES=(records appointments ai frontend proxy)
# The db image (profile rag-db) has a stable tag, the compose default, not the SHA: a new tag would recreate
# Postgres on every deploy and rollback. It is not in SERVICES, so remove_old_images never touches it.
readonly DB_IMAGE=therabrief-db:local

# For the checks before the release: nothing has been changed yet.
refuse() { echo "$* (nothing changed)" >&2; exit 1; }

[[ $DEPLOY_SHA =~ ^[0-9a-f]{40}$ ]] || refuse "not a full commit SHA"
[[ $MIN_FREE_DISK_GB =~ ^[0-9]+$ && $BUILD_CACHE_KEEP_GB =~ ^[0-9]+$ ]] ||
  refuse "MIN_FREE_DISK_GB and BUILD_CACHE_KEEP_GB must be whole numbers"
install -d -m 755 "$app_dir"
install -d -m 700 "$etc_dir"
cd "$app_dir"

echo "1/8 disk and commit"
free_gb=$(df -P -BG "$app_dir" | awk 'NR == 2 { sub(/G$/, "", $4); print $4 }')
[[ $free_gb =~ ^[0-9]+$ ]] || refuse "cannot read the free disk space"
(( free_gb >= MIN_FREE_DISK_GB )) || refuse "only $free_gb GB free, at least $MIN_FREE_DISK_GB GB needed before a build"

# The whole allowed branch is fetched (the repository is small and the checkout is kept between
# deploys), so an earlier commit on it can be deployed again and the branch check has the history.
if [[ ! -d $checkout/.git ]]; then
  git init -q "$checkout"
  git -C "$checkout" remote add origin "$REPO_URL"
fi
git -C "$checkout" remote set-url origin "$REPO_URL"
git -C "$checkout" fetch -q --no-tags origin "+refs/heads/$DEPLOY_BRANCH:refs/remotes/origin/$DEPLOY_BRANCH" ||
  refuse "git fetch of $DEPLOY_BRANCH failed"
git -C "$checkout" cat-file -e "$DEPLOY_SHA^{commit}" 2>/dev/null ||
  refuse "commit ${DEPLOY_SHA:0:12} is not on $DEPLOY_BRANCH"
git -C "$checkout" merge-base --is-ancestor "$DEPLOY_SHA" "origin/$DEPLOY_BRANCH" ||
  refuse "commit ${DEPLOY_SHA:0:12} is not on $DEPLOY_BRANCH"
git -C "$checkout" checkout -q --detach --force "$DEPLOY_SHA" || refuse "git checkout of ${DEPLOY_SHA:0:12} failed"
git -C "$checkout" clean -q -ffdx
[[ $(git -C "$checkout" rev-parse HEAD) == "$DEPLOY_SHA" ]] || refuse "the checkout is not at ${DEPLOY_SHA:0:12}"
# umask 077 writes the checkout at 600, Docker COPY keeps that mode, and the containers run as non-root
# users. The checkout is only public repository files; the secrets are in $etc_dir.
chmod -R a+rX "$checkout"

# The account ID comes from the instance role, so it never goes into git.
account=$(aws sts get-caller-identity --query Account --output text)
previous=$(cat "$app_dir/last-good-sha" 2>/dev/null || true)

# The release's RAG_STORE decides whether the db runs (decision 57): postgres needs the db secret, the db env
# file, the ai-only env file's values and the profile rag-db; memory needs none of them. Checked before anything
# changes.
release_env=$checkout/deploy/app.env.ec2
rag_store=$(sed -n 's/^RAG_STORE=//p' "$release_env")
[[ $rag_store == memory || $rag_store == postgres ]] || refuse "RAG_STORE in deploy/app.env.ec2 must be memory or postgres"
db_names=()
if [[ $rag_store == postgres ]]; then
  for key in POSTGRES_USER AI_DB_USER AI_DB_NAME; do
    value=$(sed -n "s/^$key=//p" "$release_env")
    [[ $value =~ ^[a-z][a-z0-9_]{0,62}$ ]] || refuse "$key in deploy/app.env.ec2 is missing or not lowercase letters, digits and _"
    db_names+=("$value")
  done
  [[ ${db_names[1]} != "${db_names[0]}" ]] || refuse "AI_DB_USER must not be POSTGRES_USER"
fi

# AUTH_MODE=cognito (docs/cognito-plan.md, PR 6) needs a user pool as the issuer, and the access key that
# cognito-server-key.sh put here. The key is never printed, never goes into app.env (all four app containers read it),
# and a dev release does not get it. The value checks name the file, never a value.
auth_mode=$(sed -n 's/^AUTH_MODE=//p' "$release_env")
cognito_key=$etc_dir/records-cognito.env
case $auth_mode in
  dev) records_cognito_env=$etc_dir/no-cognito-key.env ;;
  cognito)
    records_cognito_env=$cognito_key
    grep -Eqx 'AUTH_ISSUER=https://cognito-idp\.[a-z0-9-]+\.amazonaws\.com/[a-z0-9-]+_[0-9A-Za-z]+' "$release_env" ||
      refuse "AUTH_ISSUER in deploy/app.env.ec2 is not a user pool"
    [[ -f $cognito_key ]] || refuse "there is no Cognito access key on this server: run deploy/cognito-server-key.sh"
    [[ -O $cognito_key && $(stat -c %a "$cognito_key") == 600 ]] || refuse "$cognito_key must be root's own, mode 600"
    key_form='^COGNITO_ACCESS_KEY_ID=AKIA[A-Z0-9]{16}[[:space:]]COGNITO_SECRET_ACCESS_KEY=[A-Za-z0-9/+]{40}$'
    [[ $(<"$cognito_key") =~ $key_form ]] ||
      refuse "$cognito_key is not as deploy/cognito-server-key.sh writes it: run that script again"
    ;;
  *) refuse "AUTH_MODE in deploy/app.env.ec2 must be dev or cognito" ;;
esac

# The app secret (25-app-secret.sh) is read before the release, so a missing one changes nothing.
# AWS error messages hold the account ID and this output is kept (and public in CD): not passed on.
app_secret=$(aws secretsmanager get-secret-value --secret-id "$APP_SECRET_ID" --query SecretString --output text 2>/dev/null) ||
  refuse "cannot read the secret $APP_SECRET_ID: create it (deploy/25-app-secret.sh) and allow it (deploy/40-iam.sh)"
# Turns the secret's JSON into env file lines. Names a bad key, never its value. The value goes in
# on stdin, never as an argument.
parse_py=$(cat <<'PY'
import json, re, sys
name = sys.argv[1]
try:
    data = json.load(sys.stdin)
    assert isinstance(data, dict)
except (ValueError, AssertionError):
    sys.exit(f"the secret {name} is not a JSON object")
for key in ("SUMMARY_SERVICE_SECRET", "HANDBOOK_SERVICE_SECRET", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"):
    value = data.get(key)
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        sys.exit(f"the secret {name}: {key} is missing or has characters that are not allowed")
    if key.endswith("_SERVICE_SECRET") and len(value) < 32:
        sys.exit(f"the secret {name}: {key} is shorter than 32 characters")
    print(f"{key}={value}")
PY
)
app_secret_lines=$(printf '%s' "$app_secret" | python3 -c "$parse_py" "$APP_SECRET_ID") ||
  refuse "fix the secret with deploy/25-app-secret.sh"
unset app_secret

# The db secret (26-db-secret.sh), read only with postgres: with memory it is never fetched, so it need not
# exist. Same mechanism and the same rules as the app secret. Two sets of env file lines, never printed:
# "ai" for ai-db.env (read by ai only): DATABASE_URL, built here (host db, the app role; the password is
# URL-safe, so it needs no escaping) and never stored in Secrets Manager, and RAG_HASH_KEY; "db" for db.env
# (the db container): the names from the release and the two passwords.
ai_db_lines="" db_env_lines=""
if [[ $rag_store == postgres ]]; then
  db_secret=$(aws secretsmanager get-secret-value --secret-id "$DB_SECRET_ID" --query SecretString --output text 2>/dev/null) ||
    refuse "cannot read the secret $DB_SECRET_ID: create it (deploy/26-db-secret.sh) and allow it (deploy/40-iam.sh)"
  db_py=$(cat <<'PY'
import json, re, sys
name, mode, admin_user, app_user, app_db = sys.argv[1:6]
try:
    data = json.load(sys.stdin)
    assert isinstance(data, dict)
except (ValueError, AssertionError):
    sys.exit(f"the secret {name} is not a JSON object")
db = {}
for key in ("AI_DB_PASSWORD", "POSTGRES_PASSWORD", "RAG_HASH_KEY"):
    value = data.get(key)
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        sys.exit(f"the secret {name}: {key} is missing or has characters that are not allowed")
    if len(value) < 32:
        sys.exit(f"the secret {name}: {key} is shorter than 32 characters")
    db[key] = value
if mode == "ai":
    lines = {"DATABASE_URL": f"postgresql://{app_user}:{db['AI_DB_PASSWORD']}@db:5432/{app_db}",
             "RAG_HASH_KEY": db["RAG_HASH_KEY"]}
else:
    lines = {"POSTGRES_USER": admin_user, "POSTGRES_PASSWORD": db["POSTGRES_PASSWORD"],
             "AI_DB_USER": app_user, "AI_DB_NAME": app_db, "AI_DB_PASSWORD": db["AI_DB_PASSWORD"]}
for key, value in lines.items():
    print(f"{key}={value}")
PY
)
  ai_db_lines=$(printf '%s' "$db_secret" | python3 -c "$db_py" "$DB_SECRET_ID" ai "${db_names[@]}") ||
    refuse "fix the secret with deploy/26-db-secret.sh"
  db_env_lines=$(printf '%s' "$db_secret" | python3 -c "$db_py" "$DB_SECRET_ID" db "${db_names[@]}") ||
    refuse "fix the secret with deploy/26-db-secret.sh"
  unset db_secret
fi

# True when the 5 images of this commit are already on the disk (an earlier deploy built them), and with
# postgres the db image too.
images_present() {
  local service
  for service in "${SERVICES[@]}"; do
    docker image inspect "$service:$DEPLOY_SHA" >/dev/null 2>&1 || return 1
  done
  if [[ $rag_store == postgres ]]; then docker image inspect "$DB_IMAGE" >/dev/null 2>&1 || return 1; fi
}

# Writes the new release's files, builds its images if needed, starts it and checks it.
new_release() {
  local tmp secret site_domain acme_ca
  local -a build_env=(IMAGE_TAG="$DEPLOY_SHA" DEPLOY_SHA="${DEPLOY_SHA:0:12}" APP_ENV_FILE="$etc_dir/app.env"
    AI_DB_ENV_FILE="$etc_dir/ai-db.env" RECORDS_COGNITO_ENV_FILE="$records_cognito_env")
  echo "2/8 Compose files"
  install -m 600 "$checkout/docker-compose.yml" "$app_dir/docker-compose.yml"
  # SITE_DOMAIN and ACME_CA (the proxy) are read from the release's own app.env.ec2, so a rollback keeps its own.
  site_domain=$(sed -n 's/^SITE_DOMAIN=//p' "$checkout/deploy/app.env.ec2")
  acme_ca=$(sed -n 's/^ACME_CA=//p' "$checkout/deploy/app.env.ec2")
  [[ $site_domain =~ ^[A-Za-z0-9.-]+$ && $acme_ca =~ ^https://[A-Za-z0-9./_-]+$ ]] ||
    { echo "SITE_DOMAIN or ACME_CA is missing or malformed in deploy/app.env.ec2" >&2; exit 1; }
  printf 'IMAGE_TAG=%s\nAPP_ENV_FILE=%s\nAI_DB_ENV_FILE=%s\nSITE_DOMAIN=%s\nACME_CA=%s\n' "$DEPLOY_SHA" "$etc_dir/app.env" \
    "$etc_dir/ai-db.env" "$site_domain" "$acme_ca" >"$app_dir/.env"
  printf 'RECORDS_COGNITO_ENV_FILE=%s\n' "$records_cognito_env" >>"$app_dir/.env"
  # With postgres, Compose starts the db too (profile rag-db) and gives it its own env file.
  if [[ $rag_store == postgres ]]; then
    printf 'DB_ENV_FILE=%s\nCOMPOSE_PROFILES=rag-db\n' "$etc_dir/db.env" >>"$app_dir/.env"
    build_env+=(DB_ENV_FILE="$etc_dir/db.env" COMPOSE_PROFILES=rag-db)
  fi

  echo "3/8 app.env (root only)"
  tmp=$(mktemp "$etc_dir/app.env.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  secret=$(aws secretsmanager get-secret-value --secret-id "$SECRET_ID" --query SecretString --output text)
  (( ${#secret} >= 32 )) || { echo "the DEV_JWT_SECRET secret is shorter than 32 characters" >&2; exit 1; }
  {
    cat "$checkout/deploy/app.env.ec2"
    printf '\nFILES_BUCKET=%s\n' "$BUCKET_PREFIX-$account-$DEPLOY_REGION"
    printf 'DEV_JWT_SECRET=%s\n' "$secret"
    printf '%s\n' "$app_secret_lines"
  } >"$tmp"
  unset secret
  chmod 600 "$tmp"
  mv -f "$tmp" "$etc_dir/app.env"
  # ai's own env file (root only, read by ai alone): DATABASE_URL and RAG_HASH_KEY never go into app.env, which
  # all four app containers read. Written with memory too, empty, because the Compose file names it.
  tmp=$(mktemp "$etc_dir/ai-db.env.XXXXXX")
  if [[ -n $ai_db_lines ]]; then printf '%s\n' "$ai_db_lines" >"$tmp"; fi
  chmod 600 "$tmp"
  mv -f "$tmp" "$etc_dir/ai-db.env"
  # The db container's env file (root only): its passwords never go into app.env. None with memory.
  if [[ $rag_store == postgres ]]; then
    tmp=$(mktemp "$etc_dir/db.env.XXXXXX")
    printf '%s\n' "$db_env_lines" >"$tmp"
    chmod 600 "$tmp"
    mv -f "$tmp" "$etc_dir/db.env"
  else
    rm -f "$etc_dir/db.env"
  fi
  # What records gets instead of the Cognito key in dev mode. The key file itself is not part of a release: it is
  # written by cognito-server-key.sh only, and a deploy or a rollback never changes it.
  install -m 600 /dev/null "$etc_dir/no-cognito-key.env"
  trap - EXIT

  echo "4/8 build"
  if images_present; then
    echo "the images of ${DEPLOY_SHA:0:12} are already here: build skipped"
  else
    # From the checkout, where the build contexts are. The running release keeps serving meanwhile.
    # The image tag is the full SHA; the short one is baked into the frontend (build arg DEPLOY_SHA), so
    # an open tab notices the new release.
    # With postgres the profile also builds the db image (its stable tag; the base is pinned by digest).
    (cd "$checkout" && env "${build_env[@]}" docker compose build --quiet)
  fi
  start_and_check
}

# Starts the release in $app_dir from images already on this disk, and runs the deploy check. It never
# builds or pulls, so a rollback only uses the previous release's own images.
start_and_check() {
  echo "5/8 start"
  docker compose up -d --no-build --pull never --remove-orphans --wait --wait-timeout "$WAIT_SECONDS"

  echo "6/8 deploy check"
  local token records_url appointments_url check_py ready_py
  # Asks an address without a token, from inside the network, and fails unless it answers the status given last.
  ready_py=$(cat <<'PY'
import sys, urllib.error, urllib.request
timeout, *urls, want = sys.argv[1:]
failed = False
for url in urls:
    try:
        with urllib.request.urlopen(url, timeout=float(timeout)) as response:
            status = response.status
    except urllib.error.HTTPError as error:
        status = error.code
    except OSError as error:
        # urllib wraps a refused connection in URLError: name the cause (ConnectionRefusedError, TimeoutError).
        status = type(getattr(error, "reason", error)).__name__
    print(url, status)
    failed = failed or str(status) != want
sys.exit(1 if failed else 0)
PY
)
  # From the running release's app.env, so a rollback checks the URLs of the release it restored.
  records_url=$(sed -n 's/^RECORDS_URL=//p' "$etc_dir/app.env")
  appointments_url=$(sed -n 's/^APPOINTMENTS_URL=//p' "$etc_dir/app.env")
  # Also from the running release: a rollback can go from cognito back to dev.
  if [[ $(sed -n 's/^AUTH_MODE=//p' "$etc_dir/app.env") == cognito ]]; then
    cognito_check "$records_url" "$appointments_url" "$ready_py"
  else
    # A therapist token for the id deploy-check, signed inside the records container. Never printed.
    token=$(docker compose exec -T records /app/.venv/bin/python auth.py --role therapist --sub deploy-check)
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
  fi

  # ai's /ready (decision 57), its own request: no token (like /health), from inside the network (it is not
  # behind Caddy). 200 passes; a 503 (the store is down) or no answer fails the check, and the deploy rolls back.
  local ai_url
  ai_url=$(sed -n 's/^AI_URL=//p' "$etc_dir/app.env")
  [[ -n $ai_url ]] || { echo "AI_URL is missing from app.env (deploy/app.env.ec2): the /ready check cannot run" >&2; exit 1; }
  docker compose exec -T records /app/.venv/bin/python -c "$ready_py" "$CHECK_TIMEOUT_SECONDS" "$ai_url/ready" 200
}

# The deploy check with AUTH_MODE=cognito. Nobody can sign a token here, so it checks what it can without one:
# the key is in no other container, both services refuse a request without a token, and records-service reaches the
# pool's public keys and the pool itself with its own key (a lookup of a user that does not exist changes nothing).
# It cannot see whether MFA is ON, because neither the role nor the key may read that: cognito-check.sh does, from the
# owner's computer, right before the activation.
cognito_check() {
  local records_url=$1 appointments_url=$2 status_py=$3 service container_env
  for service in appointments ai frontend; do
    container_env=$(docker compose exec -T "$service" env) || { echo "cannot read the environment of $service" >&2; exit 1; }
    if grep -q '^COGNITO_.*KEY' <<<"$container_env"; then
      echo "$service has the Cognito access key: only records may have it" >&2
      exit 1
    fi
  done
  docker compose exec -T records /app/.venv/bin/python -c "$status_py" "$CHECK_TIMEOUT_SECONDS" \
    "$records_url/patients" "$appointments_url/slots" 401
  docker compose exec -T records /app/.venv/bin/python cognito_check.py
}

# The files of the release that passed, kept so a failed deploy can go back to exactly that release.
save_good() {
  install -d -m 700 "$good_dir"
  install -m 600 "$app_dir/docker-compose.yml" "$good_dir/docker-compose.yml"
  install -m 600 "$app_dir/.env" "$good_dir/.env"
  install -m 600 "$etc_dir/app.env" "$etc_dir/app.env.good"
  # The db env file and ai's env file go with the release (its .env names them): none if the release has none.
  local file
  for file in db.env ai-db.env; do
    if [[ -f $etc_dir/$file ]]; then install -m 600 "$etc_dir/$file" "$etc_dir/$file.good"; else rm -f "$etc_dir/$file.good"; fi
  done
}

# A rollback to a release without the profile leaves a running db container as it is, volume included: Compose
# does not treat a service of an inactive profile as an orphan (decision 57).
restore_good() {
  install -m 600 "$good_dir/docker-compose.yml" "$app_dir/docker-compose.yml"
  install -m 600 "$good_dir/.env" "$app_dir/.env"
  install -m 600 "$etc_dir/app.env.good" "$etc_dir/app.env"
  local file
  for file in db.env ai-db.env; do
    if [[ -f $etc_dir/$file.good ]]; then install -m 600 "$etc_dir/$file.good" "$etc_dir/$file"; else rm -f "$etc_dir/$file"; fi
  done
}

# docker image prune only removes untagged images, so old SHA tags would fill the disk. Removes the
# 5 services' local images except the new SHA and the one before it (kept for the rollback), then
# trims the build cache to BUILD_CACHE_KEEP_GB. The db image is not one of SERVICES: never removed here.
# No volume is ever removed.
remove_old_images() {
  local repo tag removed=0
  while read -r repo tag; do
    case " ${SERVICES[*]} " in
      *" $repo "*) ;;
      *) continue ;;
    esac
    [[ $tag == "$DEPLOY_SHA" || $tag == "$previous" ]] && continue
    if docker image rm "$repo:$tag" >/dev/null 2>&1; then removed=$((removed + 1)); fi
  done < <(docker image ls --format '{{.Repository}} {{.Tag}}')
  docker image prune -f >/dev/null
  echo "removed $removed old images"
  docker builder prune -f --keep-storage "${BUILD_CACHE_KEEP_GB}GB" >/dev/null
  echo "build cache trimmed to at most $BUILD_CACHE_KEEP_GB GB"
}

# set -e works inside a subshell only when the subshell is not part of a condition.
set +e
(set -e; new_release)
rc=$?
set -e

if (( rc == 0 )); then
  echo "7/8 record the good SHA"
  save_good
  printf '%s\n' "$DEPLOY_SHA" >"$app_dir/last-good-sha"
  echo "8/8 remove old images and build cache"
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
