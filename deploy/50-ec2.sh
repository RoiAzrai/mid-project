#!/usr/bin/env bash
# Step 5 (costs money: the instance and its disk). Launches RoiAzrai-TheraBrief with deploy/user-data.sh,
# waits until it runs and attaches the Elastic IP. If the instance already exists, no second one is
# launched; only the Elastic IP is checked. Needs 10-network.sh and 40-iam.sh first.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

for key in INSTANCE_TYPE VOLUME_GB SWAP_MB COMPOSE_VERSION COMPOSE_SHA256 BUILDX_VERSION BUILDX_SHA256; do
  [[ -n ${!key:-} ]] || die "$key is not set in $DEPLOY_ENV"
done
for key in VOLUME_GB SWAP_MB; do
  [[ ${!key} =~ ^[0-9]+$ ]] || die "$key must be a whole number"
done
[[ $COMPOSE_VERSION =~ ^([0-9]+)\.([0-9]+)\.[0-9]+$ ]] || die "COMPOSE_VERSION must look like 2.20.0"
# docker-compose.yml needs depends_on `required: false` (the db is optional), added in Compose 2.20 (decision 57).
# Compared as numbers: as text, 2.9 would sort after 2.20.
# 10#: a leading zero is a decimal digit, not octal (2.08 would be an arithmetic error, 2.020 would be 16).
(( 10#${BASH_REMATCH[1]} > 2 || (10#${BASH_REMATCH[1]} == 2 && 10#${BASH_REMATCH[2]} >= 20) )) ||
  die "COMPOSE_VERSION must be 2.20 or later (docker-compose.yml uses depends_on required: false)"
[[ $COMPOSE_SHA256 =~ ^[0-9a-f]{64}$ ]] || die "COMPOSE_SHA256 must be 64 lowercase hex characters"
[[ $BUILDX_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "BUILDX_VERSION must look like 0.0.0"
[[ $BUILDX_SHA256 =~ ^[0-9a-f]{64}$ ]] || die "BUILDX_SHA256 must be 64 lowercase hex characters"

check_identity

existing=$(instance_ids pending,running,stopping,stopped)
if [[ -n $existing ]]; then
  instance=${existing%%[[:space:]]*}
  info "instance $INSTANCE_NAME exists ($existing): not launching a second one"
else
  missing=0
  sg=$(sg_id)
  if [[ -z $sg ]]; then
    is_dry || die "security group $SG_NAME not found: run 10-network.sh first"
    sg="sg-DRYRUN"
  fi
  vpc=$(default_vpc_id)
  [[ -n $vpc ]] || die "there is no default VPC in $AWS_REGION"
  subnet=$(lookup aws ec2 describe-subnets \
    --filters "Name=vpc-id,Values=$vpc" Name=default-for-az,Values=true \
    --query 'Subnets[0].SubnetId' --output text)
  [[ -n $subnet ]] || die "the default VPC has no default subnet"
  if ! exists NoSuchEntity aws iam get-instance-profile --instance-profile-name "$PROFILE_NAME"; then
    is_dry || die "instance profile $PROFILE_NAME not found: run 40-iam.sh first"
    missing=1
  fi

  # The Compose and buildx plugin versions and their sha256 come from deploy.env.
  user_data=$(mktemp)
  trap 'rm -f "$user_data"' EXIT
  sed -e "s/__COMPOSE_VERSION__/$COMPOSE_VERSION/" -e "s/__COMPOSE_SHA256__/$COMPOSE_SHA256/" \
    -e "s/__BUILDX_VERSION__/$BUILDX_VERSION/" -e "s/__BUILDX_SHA256__/$BUILDX_SHA256/" \
    -e "s/__SWAP_MB__/$SWAP_MB/" "$DEPLOY_DIR/user-data.sh" >"$user_data"
  if grep -Eq '__(COMPOSE_VERSION|COMPOSE_SHA256|BUILDX_VERSION|BUILDX_SHA256|SWAP_MB)__' "$user_data"; then die "a placeholder is left in user-data.sh"; fi

  info "launching $INSTANCE_NAME ($INSTANCE_TYPE)"
  instance=$(NO_EC2_CHECK=$missing run aws ec2 run-instances \
    --image-id "$AMI_PARAM" \
    --instance-type "$INSTANCE_TYPE" \
    --subnet-id "$subnet" \
    --security-group-ids "$sg" \
    --iam-instance-profile "Name=$PROFILE_NAME" \
    --credit-specification CpuCredits=standard \
    --metadata-options HttpEndpoint=enabled,HttpTokens=required,HttpPutResponseHopLimit=2,InstanceMetadataTags=disabled \
    --block-device-mappings "DeviceName=/dev/xvda,Ebs={VolumeSize=$VOLUME_GB,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}" \
    --user-data "file://$user_data" \
    --tag-specifications "$(ec2_tags instance "$INSTANCE_NAME")" "$(ec2_tags volume "$INSTANCE_NAME")" \
    --query 'Instances[0].InstanceId' --output text)
  if is_dry; then instance="i-DRYRUN"; fi
  run aws ec2 wait instance-running --instance-ids "$instance"
fi

load_eip
if [[ -z $EIP_ALLOC ]]; then
  is_dry || die "Elastic IP $EIP_NAME not found: run 10-network.sh first"
  EIP_ALLOC="eipalloc-DRYRUN"
fi
if [[ $EIP_INSTANCE == "$instance" ]]; then
  info "Elastic IP already attached to $instance"
else
  run aws ec2 associate-address --allocation-id "$EIP_ALLOC" --instance-id "$instance" \
    --query AssociationId --output text
fi

info "EC2 done. Next: wait until SSM shows the instance Online (README, first deploy step 3)"
