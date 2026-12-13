#!/usr/bin/env bash
# Wipes the demo data on the dev instance so seed-demo can reseed from scratch. The four app tables are
# deleted and created again with the definitions of 20-data.sh (same names, keys, indexes and billing).
# The S3 objects under the three prefixes below are deleted; nothing else in the bucket is. Never clinic/
# (the clinic handbook stays), never the bucket, the secret, IAM, or the dev users file.
# Run it from a laptop with the local AWS profile: the instance role cannot delete tables or items.
# Dry run by default (DRY_RUN=1). A real run needs DRY_RUN=0 and CONFIRM_WIPE=delete-demo-data.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

# The only S3 prefixes this script may delete. Exact matches: anything else is refused.
readonly -a WIPE_S3_PREFIXES=("audio/" "transcripts/" "pdf/")
readonly -a WIPE_TABLES=("$PATIENTS_TABLE" "$NOTES_TABLE" "$APPOINTMENTS_TABLE" "$ACTIONS_TABLE")

# True only for one of the allowlisted prefixes. clinic/ is refused by name as well.
s3_prefix_allowed() {
  local prefix=$1 allowed
  [[ $prefix != clinic/* ]] || return 1
  for allowed in "${WIPE_S3_PREFIXES[@]}"; do
    [[ $prefix == "$allowed" ]] && return 0
  done
  return 1
}

# The app's own setting on the instance (app.env.ec2) must be dev: this script never wipes anything else.
require_dev_app_env() {
  local env_file=$1 value
  value=$(sed -n 's/^APP_ENV=//p' "$env_file")
  [[ $value == dev ]] || die "APP_ENV in $env_file must be dev, not '$value'"
}

table_exists() {
  exists ResourceNotFoundException aws dynamodb describe-table --table-name "$1"
}

# Items, or 0 when the table is not there (a dry run on an empty account).
count_items() {
  if table_exists "$1"; then
    lookup aws dynamodb scan --table-name "$1" --select COUNT --query Count --output text
  else
    echo 0
  fi
}

# Objects under a prefix. The query is quoted for the shell and read by the CLI, not by bash.
# shellcheck disable=SC2016
count_objects() {
  lookup aws s3api list-objects-v2 --bucket "$BUCKET" --prefix "$1" \
    --query 'length(Contents || `[]`)' --output text
}

wipe_table() {
  local name=$1
  if table_exists "$name"; then
    info "deleting table $name"
    run aws dynamodb delete-table --table-name "$name" --query TableDescription.TableStatus --output text
    run aws dynamodb wait table-not-exists --table-name "$name"
  else
    info "table $name is already gone"
  fi
}

delete_s3_prefix() {
  local prefix=$1
  s3_prefix_allowed "$prefix" || die "refusing to delete under '$prefix': it is not on the allowlist"
  info "deleting s3://$BUCKET/$prefix"
  run aws s3 rm "s3://$BUCKET/$prefix" --recursive --only-show-errors
}

main() {
  check_identity
  require_dev_app_env "$DEPLOY_DIR/app.env.ec2"
  local name prefix
  for name in "${WIPE_TABLES[@]}"; do
    [[ $name == therabrief-* ]] || die "refusing table $name: its name must start with therabrief-"
  done
  if ! is_dry && [[ ${CONFIRM_WIPE:-} != delete-demo-data ]]; then
    die "a real run deletes the demo data: set CONFIRM_WIPE=delete-demo-data to confirm"
  fi

  info "counts before the wipe"
  local count
  for name in "${WIPE_TABLES[@]}"; do
    count=$(count_items "$name")  # an assignment, so a failed read stops the script (set -e)
    echo "    $name: $count items" >&2
  done
  for prefix in "${WIPE_S3_PREFIXES[@]}"; do
    count=$(count_objects "$prefix")
    echo "    s3://$BUCKET/$prefix: $count objects" >&2
  done
  info "clinic/ is not touched"

  for name in "${WIPE_TABLES[@]}"; do
    wipe_table "$name"
  done
  create_patients_table
  create_notes_table
  create_appointments_table
  create_actions_table
  if ! is_dry; then
    for name in "${WIPE_TABLES[@]}"; do
      wait_table_active "$name"
    done
  fi
  for prefix in "${WIPE_S3_PREFIXES[@]}"; do
    delete_s3_prefix "$prefix"
  done
  info "wipe done. Next: seed-demo in the frontend container (deploy/README.md)"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
