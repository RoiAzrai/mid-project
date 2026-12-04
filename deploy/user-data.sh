#!/bin/bash
# First boot only (cloud-init runs it as root). 50-ec2.sh fills in the three placeholders below from deploy.env.
# Output goes to /var/log/cloud-init-output.log. Nothing secret is handled here.
set -euo pipefail

COMPOSE_VERSION="__COMPOSE_VERSION__"
COMPOSE_SHA256="__COMPOSE_SHA256__"
SWAP_MB="__SWAP_MB__"

# Docker, and the ECR credential helper so root never needs a 12-hour docker login token.
dnf install -y docker amazon-ecr-credential-helper
systemctl enable --now docker

# Docker Compose plugin, pinned by version and checked against its sha256.
plugin_dir="/usr/local/lib/docker/cli-plugins"
mkdir -p "$plugin_dir"
curl -fsSL --retry 3 -o /tmp/docker-compose \
  "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-x86_64"
echo "${COMPOSE_SHA256}  /tmp/docker-compose" | sha256sum -c -
install -m 755 /tmp/docker-compose "$plugin_dir/docker-compose"
rm -f /tmp/docker-compose

install -d -m 700 /root/.docker
printf '{"credsStore":"ecr-login"}\n' >/root/.docker/config.json

# Swap: t3.small has 2 GiB of memory.
if [ ! -f /swapfile ]; then
  dd if=/dev/zero of=/swapfile bs=1M count="$SWAP_MB" status=none
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap defaults 0 0' >>/etc/fstab
fi

# /etc/therabrief holds the root-only app.env; /opt/therabrief holds the Compose files.
install -d -m 700 /etc/therabrief
install -d -m 755 /opt/therabrief

echo "therabrief user-data done"
