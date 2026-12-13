#!/usr/bin/env bash
# Any time (free). Opens port 443 (https) to one IP: removes every port-443 rule, then adds IP/32. The open
# port-80 rule (certificate and redirect, 10-network.sh) is left as it is.
# Usage: set-my-ip.sh [IP]   With no IP, it detects your public IP and asks you to confirm.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

[[ $# -le 1 ]] || die "usage: $0 [IP]"
check_identity

ip=${1:-}
if [[ -z $ip ]]; then
  ip=$(curl -fsS --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]')
  check_ipv4 "$ip"
  read -r -p "Your public IP looks like $ip. Allow only this IP on port 443 (https)? [y/N] " answer
  [[ $answer == [yY] ]] || die "cancelled, nothing changed"
fi
check_ipv4 "$ip"

sg=$(sg_id)
[[ -n $sg ]] || die "security group $SG_NAME not found: run 10-network.sh first"
set_owner_ip "$sg" "$ip"
info "port 443 is open to $ip/32 only"
