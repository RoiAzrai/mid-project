#!/usr/bin/env bash
# Writes the four local .env files (records, appointments, ai, frontend) with one new random
# DEV_JWT_SECRET shared by all four. The files are gitignored and readable by you only.
# Refuses to overwrite: if any of them exists, nothing is written.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RECORDS="$ROOT/services/records-service/.env"
APPOINTMENTS="$ROOT/services/appointments-service/.env"
AI="$ROOT/services/ai-service/.env"
FRONTEND="$ROOT/services/frontend/.env"

for file in "$RECORDS" "$APPOINTMENTS" "$AI" "$FRONTEND"; do
  if [[ -e $file ]]; then
    echo "make-env: $file exists. Nothing written: delete the four files to start over," >&2
    echo "or keep yours (DEV_JWT_SECRET, AUTH_ISSUER and AUTH_AUDIENCE must match in all four)." >&2
    exit 1
  fi
done

umask 077
# 48 random bytes, URL-safe base64 without padding: 64 characters. Never printed.
secret=$(head -c 48 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')

auth() {
  cat <<EOF
APP_ENV=dev
AUTH_MODE=dev
AUTH_ISSUER=therabrief-dev
AUTH_AUDIENCE=therabrief-dev
DEV_JWT_SECRET=$secret
EOF
}

{
  echo "# Local run against moto (scripts/local/README.md). Written by scripts/local/make-env.sh."
  auth
  echo "AWS_REGION=us-east-1"
  echo "PATIENTS_TABLE=therabrief-local-patients"
  echo "NOTES_TABLE=therabrief-local-notes"
  echo "FILES_BUCKET=therabrief-local-files"
} >"$RECORDS"

{
  echo "# Local run against moto (scripts/local/README.md). Written by scripts/local/make-env.sh."
  auth
  echo "AWS_REGION=us-east-1"
  echo "APPOINTMENTS_TABLE=therabrief-local-appointments"
  echo "APPOINTMENTS_PATIENT_INDEX=patient-index"
} >"$APPOINTMENTS"

# No AWS_REGION on purpose: without it ai-service makes no Bedrock client, so a local brief ends as
# 502. env.sh (fake keys, local endpoint) still guards a shell that exports a region itself.
{
  echo "# Local run against moto (scripts/local/README.md). Written by scripts/local/make-env.sh."
  auth
  echo "RECORDS_URL=http://localhost:8002"
  echo "APPOINTMENTS_URL=http://localhost:8001"
  echo "BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0"
  # Required, no default (decision 52): the RAG vectors stay in memory here.
  echo "RAG_STORE=memory"
  # Content tracing for the Langfuse Cloud project: synthetic data only, APP_ENV=dev here. It sends
  # nothing until you add the three keys below by hand (they are never written by this script).
  echo "LANGFUSE_LOG_CONTENT=true"
  echo "# LANGFUSE_PUBLIC_KEY=<your Langfuse public key>"
  echo "# LANGFUSE_SECRET_KEY=<your Langfuse secret key>"
  echo "# LANGFUSE_HOST=<your Langfuse region URL>"
} >"$AI"

{
  echo "# Local run (scripts/local/README.md). Written by scripts/local/make-env.sh."
  auth
  echo "RECORDS_URL=http://localhost:8002"
  echo "APPOINTMENTS_URL=http://localhost:8001"
  echo "AI_URL=http://localhost:8003"
  echo "COOKIE_SECURE=false"
  echo "DEV_USERS_FILE=.dev-users.json"
} >"$FRONTEND"

echo "make-env: wrote $RECORDS, $APPOINTMENTS, $AI and $FRONTEND (one shared secret, mode 600)."
