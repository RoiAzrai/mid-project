#!/usr/bin/env bash
# Step 3 (costs money once images are pushed: ECR storage). The 4 image repositories.
# Tags cannot be overwritten (a SHA tag always means the same image), scan on push, and a lifecycle rule.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

check_identity

lifecycle='{"rules":[
 {"rulePriority":1,"description":"Untagged images expire after 1 day",
  "selection":{"tagStatus":"untagged","countType":"sinceImagePushed","countUnit":"days","countNumber":1},
  "action":{"type":"expire"}},
 {"rulePriority":2,"description":"Keep the newest 10 images",
  "selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},
  "action":{"type":"expire"}}]}'

for repo in "${REPOS[@]}"; do
  if exists RepositoryNotFoundException aws ecr describe-repositories --repository-names "$repo"; then
    info "repository $repo exists"
  else
    info "creating repository $repo"
    run aws ecr create-repository --repository-name "$repo" --image-tag-mutability IMMUTABLE \
      --image-scanning-configuration scanOnPush=true \
      --tags "Key=Project,Value=$PROJECT" "Key=Name,Value=$repo" \
      --query repository.repositoryName --output text
  fi
  # Written on every run, so a re-run repairs drift.
  run aws ecr put-image-tag-mutability --repository-name "$repo" --image-tag-mutability IMMUTABLE \
    --query imageTagMutability --output text
  run aws ecr put-image-scanning-configuration --repository-name "$repo" \
    --image-scanning-configuration scanOnPush=true --query repositoryName --output text
  run aws ecr put-lifecycle-policy --repository-name "$repo" --lifecycle-policy-text "$lifecycle" \
    --query repositoryName --output text
done

info "ECR done"
