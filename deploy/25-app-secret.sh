#!/usr/bin/env bash
# Step 2b (costs money: the secret is billed monthly). Creates the app secret, or writes a new value
# into it: the two Langfuse keys, typed at hidden prompts, and two new random service secrets:
# SUMMARY_SERVICE_SECRET (records-service and ai-service) and HANDBOOK_SERVICE_SECRET (the same two
# services, for the clinic handbook).
# Nothing is printed, and the values go to AWS through a private temp file, never as arguments.
# Every run makes new service secrets, so deploy again after an update: records-service and
# ai-service then get them together.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
set +x  # even under "bash -x", nothing below is traced
umask 077

check_identity

if exists ResourceNotFoundException aws secretsmanager describe-secret --secret-id "$APP_SECRET_NAME"; then
  info "secret $APP_SECRET_NAME exists: its value will be replaced"
  write=(aws secretsmanager put-secret-value --secret-id "$APP_SECRET_NAME")
else
  info "creating secret $APP_SECRET_NAME"
  write=(aws secretsmanager create-secret --name "$APP_SECRET_NAME"
    --description "TheraBrief service secret and Langfuse keys"
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$APP_SECRET_NAME")
fi

secret_file=$(mktemp)  # mode 600
trap 'shred -u "$secret_file" 2>/dev/null || rm -f "$secret_file"' EXIT

# A dry run sends nothing, so it asks for nothing.
if ! is_dry; then
  read -rsp "Langfuse public key (hidden): " public_key || true
  echo >&2
  read -rsp "Langfuse secret key (hidden): " secret_key || true
  echo >&2
  # The messages never repeat what was typed.
  [[ ${public_key:-} =~ ^pk-lf-[A-Za-z0-9-]+$ ]] || die "that is not a Langfuse public key (it starts with pk-lf-)"
  [[ ${secret_key:-} =~ ^sk-lf-[A-Za-z0-9-]+$ ]] || die "that is not a Langfuse secret key (it starts with sk-lf-)"
  # 48 random bytes, URL-safe base64 without padding: 64 characters.
  service_secret=$(head -c 48 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')
  handbook_secret=$(head -c 48 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')
  # printf is built into bash: the values never appear in the process list.
  printf '{"SUMMARY_SERVICE_SECRET":"%s","HANDBOOK_SERVICE_SECRET":"%s","LANGFUSE_PUBLIC_KEY":"%s","LANGFUSE_SECRET_KEY":"%s"}' \
    "$service_secret" "$handbook_secret" "$public_key" "$secret_key" >"$secret_file"
  unset service_secret handbook_secret public_key secret_key
fi

run "${write[@]}" --secret-string "file://$secret_file" --query Name --output text

info "app secret done"
