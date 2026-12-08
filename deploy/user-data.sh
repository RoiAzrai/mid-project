#!/bin/bash
# First boot only (cloud-init runs it as root). 50-ec2.sh fills in the five placeholders below from deploy.env.
# Output goes to /var/log/cloud-init-output.log. Nothing secret is handled here.
# There is no registry: git fetches the commit from the public repository and Docker builds the images here.
set -euo pipefail

COMPOSE_VERSION="__COMPOSE_VERSION__"
COMPOSE_SHA256="__COMPOSE_SHA256__"
BUILDX_VERSION="__BUILDX_VERSION__"
BUILDX_SHA256="__BUILDX_SHA256__"
SWAP_MB="__SWAP_MB__"

# Docker, and git for instance-deploy.sh. Nothing is pulled from a registry, so Docker needs no login.
dnf install -y docker git
systemctl enable --now docker

# Docker Compose plugin, pinned by version and checked against its sha256.
plugin_dir="/usr/local/lib/docker/cli-plugins"
mkdir -p "$plugin_dir"
curl -fsSL --retry 3 -o /tmp/docker-compose \
  "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-x86_64"
echo "${COMPOSE_SHA256}  /tmp/docker-compose" | sha256sum -c -
install -m 755 /tmp/docker-compose "$plugin_dir/docker-compose"
rm -f /tmp/docker-compose

# Docker buildx plugin (docker compose build needs it), pinned by version and checked against its sha256.
# A wrong checksum stops this script here (set -e): the instance is never left with an unchecked plugin.
curl -fsSL --retry 3 -o /tmp/docker-buildx \
  "https://github.com/docker/buildx/releases/download/v${BUILDX_VERSION}/buildx-v${BUILDX_VERSION}.linux-amd64"
echo "${BUILDX_SHA256}  /tmp/docker-buildx" | sha256sum -c -
install -m 755 /tmp/docker-buildx "$plugin_dir/docker-buildx"
rm -f /tmp/docker-buildx

# Swap, kept as a safety margin for the image builds.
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
