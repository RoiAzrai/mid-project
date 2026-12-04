#!/usr/bin/env bash
# Step 0: read-only checks. Creates nothing and costs nothing.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

version=$(aws --version 2>&1) || die "the AWS CLI is not installed"
[[ $version == aws-cli/2.* ]] || die "AWS CLI v2 is required (found: $version)"
info "AWS CLI v2 found"

command -v session-manager-plugin >/dev/null || die "session-manager-plugin is not installed (README, manual step M5)"
info "session-manager-plugin found"

docker version --format '{{.Server.Version}}' >/dev/null 2>&1 || die "Docker is not installed or not running"
info "Docker is running"

check_identity

vpc=$(default_vpc_id)
[[ -n $vpc ]] || die "there is no default VPC in $AWS_REGION"
info "default VPC found: $vpc"

info "preflight passed"
