#!/usr/bin/env bash
# Checks for .github/workflows/cd.yaml (M4.4). Plain bash: no AWS call, no deploy.env.
#   cd-check.sh gate               Is CD switched on and set up? Prints enabled=true|false (to $GITHUB_OUTPUT
#                                  in Actions). Reads CD_ENABLED, DEPLOY_ROLE_ARN, DEPLOY_REGION, INPUT_SHA
#                                  and GITHUB_REF. CD switched off: a notice and exit 0, so main stays green.
#   cd-check.sh on-main SHA        The SHA must be on origin/main (run inside the checkout).
#   cd-check.sh summary SHA LOG    One line for the run summary, from ssm-deploy.sh's output in LOG.
set -euo pipefail

die() { echo "::error::$*" >&2; exit 1; }
sha_ok() { [[ $1 =~ ^[0-9a-f]{40}$ ]]; }

gate() {
  local out=${GITHUB_OUTPUT:-/dev/stdout}
  if [[ ${CD_ENABLED:-} != true ]]; then
    echo "::notice title=CD skipped::CD_ENABLED is not true: nothing deployed (deploy/README.md, MANUAL G5)"
    echo "enabled=false" >>"$out"
    return
  fi
  # Values are never printed: the role ARN holds the account ID.
  [[ -n ${DEPLOY_ROLE_ARN:-} ]] || die "CD_ENABLED is true but the secret AWS_DEPLOY_ROLE_ARN is not set (MANUAL G2)"
  [[ $DEPLOY_ROLE_ARN =~ ^arn:aws:iam::[0-9]{12}:role/therabrief-github-deploy$ ]] ||
    die "the secret AWS_DEPLOY_ROLE_ARN is not the ARN of the role therabrief-github-deploy"
  [[ -n ${DEPLOY_REGION:-} ]] || die "CD_ENABLED is true but the variable AWS_REGION is not set (MANUAL G3)"
  if [[ -n ${GITHUB_REF:-} && $GITHUB_REF != refs/heads/main ]]; then
    die "CD runs only from main: start the workflow on the main branch"
  fi
  if [[ -n ${INPUT_SHA:-} ]] && ! sha_ok "$INPUT_SHA"; then
    die "the sha input must be a full 40-character lowercase commit SHA"
  fi
  echo "enabled=true" >>"$out"
}

on_main() {
  local sha=$1 main_ref=origin/main
  sha_ok "$sha" || die "not a full 40-character commit SHA"
  git merge-base --is-ancestor "$sha" "$main_ref" 2>/dev/null || die "commit ${sha:0:12} is not on main"
  echo "commit ${sha:0:12} is on main"
}

summary() {
  local sha=$1 log=$2 outcome
  if [[ ! -f $log ]]; then
    outcome="not deployed: the run stopped before the deploy (see the log)"
  elif grep -q '^ROLLBACK FAILED' "$log"; then
    outcome="rollback failed: the deploy and the rollback both failed, check the instance"
  elif grep -q '^ROLLED BACK' "$log"; then
    outcome="deploy failed: rolled back to the last good release"
  elif grep -qx "deployed $sha" "$log"; then
    outcome="deployed"
  else
    outcome="not deployed (see the log)"
  fi
  echo "CD \`${sha:0:12}\`: $outcome"
}

case "${1:-} $#" in
  "gate 1") gate ;;
  "on-main 2") on_main "$2" ;;
  "summary 3") summary "$2" "$3" ;;
  *) die "usage: $0 gate | on-main SHA | summary SHA LOG" ;;
esac
