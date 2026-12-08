#!/usr/bin/env bash
# Writes the three local .env files (records, appointments, frontend) with one new random
# DEV_JWT_SECRET shared by all three. The files are gitignored and readable by you only.
# Refuses to overwrite: if any of them exists, nothing is written.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RECORDS="$ROOT/services/records-service/.env"
APPOINTMENTS="$ROOT/services/appointments-service/.env"
FRONTEND="$ROOT/services/frontend/.env"

for file in "$RECORDS" "$APPOINTMENTS" "$FRONTEND"; do
  if [[ -e $file ]]; then
    echo "make-env: $file exists. Nothing written: delete the three files to start over," >&2
    echo "or keep yours (DEV_JWT_SECRET, AUTH_ISSUER and AUTH_AUDIENCE must match in all three)." >&2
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

{
  echo "# Local run (scripts/local/README.md). Written by scripts/local/make-env.sh."
  auth
  echo "RECORDS_URL=http://localhost:8002"
  echo "APPOINTMENTS_URL=http://localhost:8001"
  echo "COOKIE_SECURE=false"
  echo "DEV_USERS_FILE=.dev-users.json"
} >"$FRONTEND"

echo "make-env: wrote $RECORDS, $APPOINTMENTS and $FRONTEND (one shared secret, mode 600)."
