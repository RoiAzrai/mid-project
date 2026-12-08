#!/usr/bin/env bash
# Creates the 3 tables and the files bucket in the LOCAL moto (moto.sh start first), with the
# keys and the indexes of deploy/20-data.sh. Names come from the services' .env files
# (make-env.sh). Safe to re-run. Refuses any endpoint that is not this machine.
set -euo pipefail
# shellcheck source=env.sh
source "$(dirname "$0")/env.sh"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [[ ! $AWS_ENDPOINT_URL =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]]; then
  echo "setup: refusing: AWS_ENDPOINT_URL is not a local address" >&2
  exit 1
fi

setting() { # setting <service folder> <key>
  local file="$ROOT/services/$1/.env" value
  value=$(grep -m1 "^$2=" "$file" 2>/dev/null | cut -d= -f2-) || true
  if [[ -z $value ]]; then
    echo "setup: $2 not found in $file: run scripts/local/make-env.sh first" >&2
    exit 1
  fi
  printf '%s' "$value"
}

PATIENTS_TABLE=$(setting records-service PATIENTS_TABLE)
NOTES_TABLE=$(setting records-service NOTES_TABLE)
BUCKET=$(setting records-service FILES_BUCKET)
APPOINTMENTS_TABLE=$(setting appointments-service APPOINTMENTS_TABLE)
APPOINTMENTS_INDEX=$(setting appointments-service APPOINTMENTS_PATIENT_INDEX)
# Optional in records-service/.env, with the same default as its config.py.
NOTES_INDEX=$(grep -m1 '^PROCESSING_INDEX=' "$ROOT/services/records-service/.env" | cut -d= -f2-) || true
NOTES_INDEX=${NOTES_INDEX:-processing-index}

local_aws() { aws --endpoint-url "$AWS_ENDPOINT_URL" "$@"; }

ensure_table() {
  local name=$1
  shift
  if local_aws dynamodb describe-table --table-name "$name" >/dev/null 2>&1; then
    echo "table $name exists"
    return
  fi
  local_aws dynamodb create-table --table-name "$name" --billing-mode PAY_PER_REQUEST "$@" >/dev/null
  echo "table $name created"
}

ensure_table "$PATIENTS_TABLE" \
  --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=patient_id,AttributeType=S \
  --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=patient_id,KeyType=RANGE

notes_index="{\"IndexName\":\"$NOTES_INDEX\",\"KeySchema\":[{\"AttributeName\":\"processing\",\"KeyType\":\"HASH\"}],\"Projection\":{\"ProjectionType\":\"KEYS_ONLY\"}}"
ensure_table "$NOTES_TABLE" \
  --attribute-definitions AttributeName=patient_id,AttributeType=S AttributeName=sk,AttributeType=S \
  AttributeName=processing,AttributeType=S \
  --key-schema AttributeName=patient_id,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --global-secondary-indexes "[$notes_index]"

# A notes table made before M7 gets the index added.
found=$(local_aws dynamodb describe-table --table-name "$NOTES_TABLE" \
  --query "Table.GlobalSecondaryIndexes[?IndexName=='$NOTES_INDEX'].IndexName | [0]" --output text)
if [[ $found == None ]]; then
  local_aws dynamodb update-table --table-name "$NOTES_TABLE" \
    --attribute-definitions AttributeName=processing,AttributeType=S \
    --global-secondary-index-updates "[{\"Create\":$notes_index}]" >/dev/null
  echo "index $NOTES_INDEX added to $NOTES_TABLE"
fi

ensure_table "$APPOINTMENTS_TABLE" \
  --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=start_time,AttributeType=S \
  AttributeName=patient_id,AttributeType=S \
  --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=start_time,KeyType=RANGE \
  --global-secondary-indexes "[{\"IndexName\":\"$APPOINTMENTS_INDEX\",\"KeySchema\":[{\"AttributeName\":\"patient_id\",\"KeyType\":\"HASH\"},{\"AttributeName\":\"start_time\",\"KeyType\":\"RANGE\"}],\"Projection\":{\"ProjectionType\":\"ALL\"}}]"

if local_aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  echo "bucket $BUCKET exists"
else
  local_aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  echo "bucket $BUCKET created"
fi
# The browser posts PDF files straight to the bucket from the local frontend.
local_aws s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration \
  '{"CORSRules":[{"AllowedOrigins":["http://localhost:3000"],"AllowedMethods":["POST"],"AllowedHeaders":["*"],"MaxAgeSeconds":300}]}'

echo "setup: local tables and bucket ready on $AWS_ENDPOINT_URL"
