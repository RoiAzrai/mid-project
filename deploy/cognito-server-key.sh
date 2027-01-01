#!/bin/bash
# Runs ON the server, as root, in a Session Manager session (README, "Cognito"). Never through Run Command.
# Puts the access key of therabrief-records-cognito into /etc/therabrief/records-cognito.env (root, mode 600), which
# only records-service reads, and only in a release with AUTH_MODE=cognito. The two values are pasted at hidden prompts:
# never shown, never an argument. The key must belong to that IAM user, or the old file stays.
# Dry run by default. For real: sudo DRY_RUN=0 bash /opt/therabrief/src/deploy/cognito-server-key.sh
set -euo pipefail
set +x
umask 077

die() { echo "ERROR: $*" >&2; exit 1; }
etc_dir=${ETC_DIR:-/etc/therabrief}  # moved only by deploy/tests/test_cognito.sh
key_file=$etc_dir/records-cognito.env
DRY_RUN=${DRY_RUN:-1}
[[ $DRY_RUN == 0 || $DRY_RUN == 1 ]] || die "DRY_RUN must be 0 or 1"
[[ $(id -u) == 0 ]] || die "run it as root (sudo)"
# With root's folder closed to others, no container user and no other account reaches the file.
[[ -d $etc_dir && -O $etc_dir && $(stat -c %a "$etc_dir") == 700 ]] || die "$etc_dir must be root's own, mode 700"
region=$(sed -n 's/^AWS_REGION=//p' "$etc_dir/app.env" 2>/dev/null) || true
[[ $region =~ ^[a-z0-9-]+$ ]] || die "there is no AWS_REGION in $etc_dir/app.env: deploy a release first"

if [[ $DRY_RUN == 1 ]]; then
  echo "DRY RUN: DRY_RUN=0 asks for the key at two hidden prompts, checks whose it is and writes $key_file (root, mode 600)"
  exit 0
fi
[[ -t 0 && -t 1 ]] || die "run it in an interactive terminal: Run Command keeps what it is given"

read -rsp "Access key id (hidden): " key_id
echo
read -rsp "Secret access key (hidden): " key_secret
echo
[[ $key_id =~ ^AKIA[A-Z0-9]{16}$ ]] || die "that is not an access key id: nothing was changed"
[[ $key_secret =~ ^[A-Za-z0-9/+]{40}$ ]] || die "that is not a secret access key: nothing was changed"

# Whose key is it? This call needs no permission. Its error text is not passed on.
owner=$(env -u AWS_SESSION_TOKEN -u AWS_PROFILE AWS_ACCESS_KEY_ID="$key_id" AWS_SECRET_ACCESS_KEY="$key_secret" AWS_REGION="$region" \
  aws sts get-caller-identity --query Arn --output text 2>/dev/null) ||
  die "AWS does not accept this key (a new one can take a few seconds): nothing was changed"
[[ $owner =~ :user/therabrief-records-cognito(-test-[a-z0-9]+)?$ ]] || die "this is another user's key: nothing was changed"

tmp=$(mktemp "$etc_dir/records-cognito.env.XXXXXX")
trap 'rm -f "$tmp"' EXIT
# printf is built into bash: the values never appear in the process list.
printf 'COGNITO_ACCESS_KEY_ID=%s\nCOGNITO_SECRET_ACCESS_KEY=%s\n' "$key_id" "$key_secret" >"$tmp"
unset key_id key_secret
chmod 600 "$tmp"
mv -f "$tmp" "$key_file"
trap - EXIT
[[ -O $key_file && $(stat -c %a "$key_file") == 600 ]] || die "$key_file is not root's own with mode 600"
echo "written: $key_file (root, mode 600). records-service gets it at the next deploy with AUTH_MODE=cognito"
