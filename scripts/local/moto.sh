#!/usr/bin/env bash
# Starts or stops moto (fake DynamoDB and S3) in Docker, on 127.0.0.1 only.
# Usage: scripts/local/moto.sh start | stop
# moto keeps everything in memory: stopping it deletes all local data.
set -euo pipefail
# shellcheck source=env.sh
source "$(dirname "$0")/env.sh"

NAME=therabrief-moto
# The same moto version as the services' uv.lock.
IMAGE=motoserver/moto:5.2.6

case "${1:-}" in
  start)
    if [[ -n $(docker ps -q --filter "name=^${NAME}$") ]]; then
      echo "moto is already running on $AWS_ENDPOINT_URL"
      exit 0
    fi
    docker run -d --rm --name "$NAME" -p "127.0.0.1:${MOTO_PORT}:5000" "$IMAGE" >/dev/null
    for _ in $(seq 1 30); do
      if curl -sf "$AWS_ENDPOINT_URL/moto-api/" >/dev/null; then
        echo "moto is running on $AWS_ENDPOINT_URL"
        exit 0
      fi
      sleep 1
    done
    echo "moto did not start: see 'docker logs $NAME'" >&2
    exit 1
    ;;
  stop)
    docker stop "$NAME" >/dev/null 2>&1 || true
    echo "moto stopped (local data deleted)"
    ;;
  *)
    echo "usage: $0 start | stop" >&2
    exit 2
    ;;
esac
