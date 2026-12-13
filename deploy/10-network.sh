#!/usr/bin/env bash
# Step 1 (costs money: the Elastic IP is billed from allocation). Security group therabrief-web
# (port 443 from OWNER_IP/32 only, port 80 open for the certificate, outbound TCP 443 only) and Elastic IP therabrief-eip.
# Usage: 10-network.sh OWNER_IP
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

[[ $# -eq 1 ]] || die "usage: $0 OWNER_IP"
owner_ip=$1
check_ipv4 "$owner_ip"
check_identity

vpc=$(default_vpc_id)
[[ -n $vpc ]] || die "there is no default VPC in $AWS_REGION"

# --- Security group ---
sg=$(sg_id)
if [[ -n $sg ]]; then
  info "security group $SG_NAME exists: $sg"
else
  info "creating security group $SG_NAME"
  sg=$(run aws ec2 create-security-group --group-name "$SG_NAME" \
    --description "TheraBrief web: https from the owner only" --vpc-id "$vpc" \
    --tag-specifications "$(ec2_tags security-group "$SG_NAME")" --query GroupId --output text)
  if is_dry; then sg="sg-DRYRUN"; fi
fi

# Outbound: TCP 443 only. A new group allows all traffic out; that rule (and any other) is removed.
https_out='IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0,Description=https-out}]'
if [[ $sg == *DRYRUN* ]]; then
  run aws ec2 revoke-security-group-egress --group-id "$sg" \
    --ip-permissions 'IpProtocol=-1,IpRanges=[{CidrIp=0.0.0.0/0}]' --query Return --output text
  run aws ec2 authorize-security-group-egress --group-id "$sg" --ip-permissions "$https_out" \
    --query Return --output text
else
  is_https="IpProtocol=='tcp' && FromPort==\`443\` && ToPort==\`443\` && CidrIpv4=='0.0.0.0/0'"
  extra=$(lookup aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
    --query "SecurityGroupRules[?IsEgress && !($is_https)].SecurityGroupRuleId" --output text)
  https=$(lookup aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
    --query "SecurityGroupRules[?IsEgress && $is_https].SecurityGroupRuleId" --output text)
  if [[ -n $extra ]]; then
    # shellcheck disable=SC2086 # one word per rule id
    run aws ec2 revoke-security-group-egress --group-id "$sg" --security-group-rule-ids $extra \
      --query Return --output text
  fi
  if [[ -z $https ]]; then
    run aws ec2 authorize-security-group-egress --group-id "$sg" --ip-permissions "$https_out" \
      --query Return --output text
  fi
fi

# Inbound: port 443 from the owner's /32 only; port 80 open to everyone as its own rule (the certificate
# check and a redirect to https, nothing else). No port 22: shell access is through SSM.
set_owner_ip "$sg" "$owner_ip"
ensure_open_http "$sg"

# --- Elastic IP ---
load_eip
if [[ -n $EIP_ALLOC ]]; then
  info "Elastic IP $EIP_NAME exists: $EIP_IP"
else
  info "allocating Elastic IP $EIP_NAME (billed from now on, attached or not)"
  run aws ec2 allocate-address --domain vpc --tag-specifications "$(ec2_tags elastic-ip "$EIP_NAME")" \
    --query PublicIp --output text
fi

info "network done"
