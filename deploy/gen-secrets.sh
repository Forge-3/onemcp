#!/bin/sh
# Fill every GENERATE placeholder in deploy/.env with a fresh random value. Existing values are kept,
# so it is safe to re-run after adding new settings.
set -eu
cd "$(dirname "$0")"
[ -f .env ] || cp .env.production.example .env
hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
b64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
tmp="$(mktemp)"
while IFS= read -r line; do
  case "$line" in
    KMS_LOCAL_MASTER_KEY=GENERATE) echo "KMS_LOCAL_MASTER_KEY=$(b64 32)" ;;
    *=GENERATE) echo "${line%%=*}=$(hex 32)" ;;
    *) echo "$line" ;;
  esac
done < .env > "$tmp"
mv "$tmp" .env
chmod 600 .env
echo "deploy/.env ready ($(grep -c '' .env) lines). Set ONEMCP_DOMAIN and ACME_EMAIL before the first start."
