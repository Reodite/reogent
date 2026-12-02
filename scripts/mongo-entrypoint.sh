#!/bin/bash
set -euo pipefail

keyfile=/data/db/.keyfile
if [[ ! -s "$keyfile" ]]; then
  umask 077
  openssl rand -base64 756 > "$keyfile"
fi
chown mongodb:mongodb "$keyfile"
chmod 400 "$keyfile"

exec /usr/local/bin/docker-entrypoint.sh "$@"
