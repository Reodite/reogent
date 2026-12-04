#!/bin/bash
set -euo pipefail

for variable in MONGO_INITDB_ROOT_PASSWORD MONGODB_APP_PASSWORD; do
  if [[ -z "${!variable:-}" ]]; then
    echo "$variable is empty. Run npm run setup:mongo to create local MongoDB credentials." >&2
    exit 1
  fi
done

keyfile=/data/db/.keyfile
if [[ ! -s "$keyfile" ]]; then
  umask 077
  openssl rand -base64 756 > "$keyfile"
fi
chown mongodb:mongodb "$keyfile"
chmod 400 "$keyfile"

exec /usr/local/bin/docker-entrypoint.sh "$@"
