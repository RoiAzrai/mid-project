#!/usr/bin/env bash
# Step 2c (costs money: the secret is billed monthly). Creates the db secret once (decision 57), with three new
# random values: AI_DB_PASSWORD (the app role), POSTGRES_PASSWORD (the db admin) and RAG_HASH_KEY (ai's chunk
# hash key). Needed before a deploy with RAG_STORE=postgres; a deploy with memory never reads it.
# It never overwrites and never reads a secret: Postgres keeps the passwords it was first given on its volume,
# and a new hash key would re-embed every vector. If the secret exists it stops (the deployer policy has no
# GetSecretValue). Nothing is printed, and the values go to AWS through a private temp file, never as arguments.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
set +x  # even under "bash -x", nothing below is traced
umask 077

check_identity

if exists ResourceNotFoundException aws secretsmanager describe-secret --secret-id "$DB_SECRET_NAME"; then
  die "secret $DB_SECRET_NAME exists: it is never overwritten (Postgres keeps these passwords on its volume; docs/runbook-pgvector-extension.md)"
fi
info "creating secret $DB_SECRET_NAME"

secret_file=$(mktemp)  # mode 600
trap 'shred -u "$secret_file" 2>/dev/null || rm -f "$secret_file"' EXIT

if is_dry; then
  info "dry run: DRY_RUN=0 makes three random values (AI_DB_PASSWORD, POSTGRES_PASSWORD, RAG_HASH_KEY), never shown, and creates the secret with them"
else
  # 48 random bytes, URL-safe base64 without padding: 64 characters (safe in a URL and an env file).
  new_secret() { head -c 48 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '='; }
  ai_db_password=$(new_secret)
  postgres_password=$(new_secret)
  rag_hash_key=$(new_secret)
  # printf is built into bash: the values never appear in the process list.
  printf '{"AI_DB_PASSWORD":"%s","POSTGRES_PASSWORD":"%s","RAG_HASH_KEY":"%s"}' \
    "$ai_db_password" "$postgres_password" "$rag_hash_key" >"$secret_file"
  unset ai_db_password postgres_password rag_hash_key
fi

run aws secretsmanager create-secret --name "$DB_SECRET_NAME" \
  --description "TheraBrief db passwords and RAG hash key (made once, never overwritten)" \
  --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$DB_SECRET_NAME" \
  --secret-string "file://$secret_file" --query Name --output text

info "db secret done"
