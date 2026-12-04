#!/usr/bin/env bash
# Any time (costs money: ECR storage). Builds the 4 images locally for linux/amd64, tags them with
# the full commit SHA and pushes them. Refuses a dirty tree, so the tag always matches the code.
# A tag that is already in ECR is skipped (tags cannot be overwritten).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

[[ $# -eq 0 ]] || die "usage: $0"
check_identity

if [[ -n $(git -C "$REPO_ROOT" status --porcelain) ]]; then
  is_dry || die "the working tree is not clean: commit first"
  warn "the working tree is not clean (allowed in a dry run only)"
fi
sha=$(git -C "$REPO_ROOT" rev-parse HEAD)
info "commit $sha"

declare -A service_dir=(
  [records]=records-service
  [appointments]=appointments-service
  [ai]=ai-service
  [frontend]=frontend
)

if is_dry; then
  echo "[dry-run] aws ecr get-login-password | docker login --username AWS --password-stdin $ECR_REGISTRY" >&2
else
  aws ecr get-login-password | docker login --username AWS --password-stdin "$ECR_REGISTRY" >/dev/null
fi

for repo in "${REPOS[@]}"; do
  image="$ECR_REGISTRY/$repo:$sha"
  if exists ImageNotFoundException aws ecr describe-images --repository-name "$repo" --image-ids "imageTag=$sha"; then
    info "$repo:$sha is already in ECR: skipped"
    continue
  fi
  info "building $repo"
  run docker build --platform linux/amd64 -t "$image" "$REPO_ROOT/services/${service_dir[$repo]}"
  run docker push --quiet "$image"
done

info "images pushed. Deploy them with: deploy/ssm-deploy.sh $sha"
