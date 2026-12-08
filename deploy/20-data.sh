#!/usr/bin/env bash
# Step 2 (costs money: the secret is billed monthly; tables and bucket cost pennies when idle).
# DynamoDB tables and the notes index, S3 bucket (encryption, public access block, TLS-only policy,
# CORS) and the DEV_JWT_SECRET secret. The secret is created once and never overwritten. A table that
# already exists only gets the index added if it is missing. Needs 10-network.sh first.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

# How long to wait for a new index on an existing table (DynamoDB builds it in the background).
INDEX_WAIT_SECONDS=${INDEX_WAIT_SECONDS:-600}
[[ $INDEX_WAIT_SECONDS =~ ^[0-9]+$ ]] || die "INDEX_WAIT_SECONDS must be a whole number"

check_identity

load_eip
cors_ip=$EIP_IP
if [[ -z $cors_ip ]]; then
  is_dry || die "no Elastic IP found: run 10-network.sh first (it is the CORS origin)"
  cors_ip="EIP-DRYRUN"
fi

# --- DynamoDB: pay per request, default AWS-owned encryption key, no deletion protection ---
ensure_table() {
  local name=$1
  shift
  if exists ResourceNotFoundException aws dynamodb describe-table --table-name "$name"; then
    info "table $name exists"
    return
  fi
  info "creating table $name"
  run aws dynamodb create-table --table-name "$name" --billing-mode PAY_PER_REQUEST \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$name" "$@" \
    --query TableDescription.TableStatus --output text
  run aws dynamodb wait table-exists --table-name "$name"
}

ensure_table "$PATIENTS_TABLE" \
  --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=patient_id,AttributeType=S \
  --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=patient_id,KeyType=RANGE

# R1: the notes sort key is the attribute "sk" (records-service/db.py).
# M7: the sparse index of the notes the recording poller still has work on, keys only.
notes_index="{\"IndexName\":\"$NOTES_INDEX\",\"KeySchema\":[{\"AttributeName\":\"processing\",\"KeyType\":\"HASH\"}],\"Projection\":{\"ProjectionType\":\"KEYS_ONLY\"}}"
ensure_table "$NOTES_TABLE" \
  --attribute-definitions AttributeName=patient_id,AttributeType=S AttributeName=sk,AttributeType=S \
  AttributeName=processing,AttributeType=S \
  --key-schema AttributeName=patient_id,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --global-secondary-indexes "[$notes_index]"

notes_index_status() {
  lookup aws dynamodb describe-table --table-name "$NOTES_TABLE" \
    --query "Table.GlobalSecondaryIndexes[?IndexName=='$NOTES_INDEX'].IndexStatus | [0]" --output text
}

# A notes table from before M7 gets the index added. In a dry run on an empty account there is no
# table to look at: the create above already has the index.
if exists ResourceNotFoundException aws dynamodb describe-table --table-name "$NOTES_TABLE"; then
  status=$(notes_index_status)
  if [[ -z $status ]]; then
    info "adding index $NOTES_INDEX to $NOTES_TABLE"
    run aws dynamodb update-table --table-name "$NOTES_TABLE" \
      --attribute-definitions AttributeName=processing,AttributeType=S \
      --global-secondary-index-updates "[{\"Create\":$notes_index}]" \
      --query TableDescription.TableStatus --output text
  else
    info "index $NOTES_INDEX exists ($status)"
  fi
  # records-service cannot query the index before it is ACTIVE. The AWS CLI has no waiter for this.
  if ! is_dry; then
    deadline=$((SECONDS + INDEX_WAIT_SECONDS))
    until [[ $(notes_index_status) == ACTIVE ]]; do
      (( SECONDS < deadline )) ||
        die "index $NOTES_INDEX is not ACTIVE after $INDEX_WAIT_SECONDS seconds: run this script again later"
      sleep 5
    done
    info "index $NOTES_INDEX is ACTIVE"
  fi
fi

# A1: keys and the patient index, all attributes copied.
ensure_table "$APPOINTMENTS_TABLE" \
  --attribute-definitions AttributeName=therapist_id,AttributeType=S AttributeName=start_time,AttributeType=S \
  AttributeName=patient_id,AttributeType=S \
  --key-schema AttributeName=therapist_id,KeyType=HASH AttributeName=start_time,KeyType=RANGE \
  --global-secondary-indexes "[{\"IndexName\":\"$APPOINTMENTS_INDEX\",\"KeySchema\":[{\"AttributeName\":\"patient_id\",\"KeyType\":\"HASH\"},{\"AttributeName\":\"start_time\",\"KeyType\":\"RANGE\"}],\"Projection\":{\"ProjectionType\":\"ALL\"}}]"

# --- S3 bucket ---
owner=(--expected-bucket-owner "$EXPECTED_ACCOUNT_ID")
if exists '\(404\)|Not Found|NoSuchBucket' aws s3api head-bucket --bucket "$BUCKET" "${owner[@]}"; then
  info "bucket exists: $BUCKET"
else
  info "creating bucket $BUCKET"
  run aws s3api create-bucket --bucket "$BUCKET" --object-ownership BucketOwnerEnforced \
    --query Location --output text
fi

# Every setting below is written on each run, so a re-run repairs drift.
run aws s3api put-public-access-block --bucket "$BUCKET" "${owner[@]}" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
run aws s3api put-bucket-ownership-controls --bucket "$BUCKET" "${owner[@]}" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
run aws s3api put-bucket-encryption --bucket "$BUCKET" "${owner[@]}" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
run aws s3api put-bucket-policy --bucket "$BUCKET" "${owner[@]}" --policy \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"DenyInsecureTransport\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"
run aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" "${owner[@]}" \
  --lifecycle-configuration '{"Rules":[{"ID":"abort-incomplete-uploads","Status":"Enabled","Filter":{"Prefix":""},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":1}}]}' >/dev/null
# R4: the browser posts files straight to S3 from the app's origin (or the review-day port-forward).
run aws s3api put-bucket-cors --bucket "$BUCKET" "${owner[@]}" --cors-configuration \
  "{\"CORSRules\":[{\"AllowedOrigins\":[\"http://$cors_ip\",\"http://localhost:$PORT_FORWARD_LOCAL_PORT\"],\"AllowedMethods\":[\"POST\"],\"AllowedHeaders\":[\"*\"],\"MaxAgeSeconds\":300}]}"
run aws s3api put-bucket-tagging --bucket "$BUCKET" "${owner[@]}" \
  --tagging "TagSet=[{Key=Project,Value=$PROJECT},{Key=Name,Value=$BUCKET}]"

# --- Secret: created once, never overwritten, never printed, never on a command line ---
if exists ResourceNotFoundException aws secretsmanager describe-secret --secret-id "$SECRET_NAME"; then
  info "secret $SECRET_NAME exists: left unchanged"
else
  info "creating secret $SECRET_NAME"
  secret_file=$(mktemp)  # mode 600
  trap 'shred -u "$secret_file" 2>/dev/null || rm -f "$secret_file"' EXIT
  # 48 random bytes, URL-safe base64 without padding: 64 characters.
  head -c 48 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=' >"$secret_file"
  run aws secretsmanager create-secret --name "$SECRET_NAME" \
    --description "TheraBrief DEV_JWT_SECRET (dev login signing key)" \
    --secret-string "file://$secret_file" \
    --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$SECRET_NAME" --query Name --output text
fi

info "data done"
