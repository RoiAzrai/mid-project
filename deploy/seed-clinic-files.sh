#!/usr/bin/env bash
# Loads the repo's handbook files (services/ai-service/handbook) into the clinic handbook in S3, the
# first time only: a file already in the bucket is skipped, so a re-run changes nothing. records-service
# owns the handbook from then on (the therapist adds, replaces and removes files in the app). Run once
# per environment, after the app is deployed. DRY_RUN=1 is the default: it prints the uploads and
# sends none. Run it for real only with the owner's approval.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

check_identity

HANDBOOK_DIR="$REPO_ROOT/services/ai-service/handbook"
PREFIX="clinic/handbook/"

# The metadata values are percent-encoded, as records-service writes them (its clinic_files.encode).
encode() { python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }

# header FILE FIELD: the value of one line of the document's header (doc_id, title, version).
header() { sed -n "s/^$2: //p" "$1" | head -n 1; }

shopt -s nullglob
files=("$HANDBOOK_DIR"/*.md "$HANDBOOK_DIR"/*.txt)
(( ${#files[@]} > 0 )) || die "no handbook files in $HANDBOOK_DIR"

for file in "${files[@]}"; do
  name=$(basename "$file")
  [[ $name =~ ^[A-Za-z0-9._-]{1,100}\.(md|txt)$ ]] || die "not a plain file name: $name"
  key="$PREFIX$name"

  if exists 'Not Found|NotFound|404' aws s3api head-object --bucket "$BUCKET" --key "$key"; then
    info "already in the clinic handbook: $name (skipped)"
    continue
  fi

  title=$(header "$file" title)
  version=$(header "$file" version)
  [[ -n $title && -n $version ]] || die "$name has no title or version in its header"
  case $name in *.md) content_type=text/markdown ;; *) content_type=text/plain ;; esac

  info "uploading $name"
  run aws s3api put-object --bucket "$BUCKET" --key "$key" --body "$file" \
    --content-type "$content_type" \
    --metadata "name=$name,title=$(encode "$title"),version=$(encode "$version"),uploaded-by=seed" \
    --query ETag --output text
done

info "clinic handbook seed done"
