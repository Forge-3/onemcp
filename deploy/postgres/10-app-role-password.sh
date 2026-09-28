#!/bin/sh
# Runs once, on the first start of an empty volume, after infra/postgres/init.sql (00-init.sql):
# replaces the development password of the RLS app role with ONEMCP_APP_DB_PASSWORD.
set -eu
: "${ONEMCP_APP_DB_PASSWORD:?ONEMCP_APP_DB_PASSWORD is required}"
psql -v ON_ERROR_STOP=1 -v pw="$ONEMCP_APP_DB_PASSWORD" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
ALTER ROLE onemcp_app PASSWORD :'pw';
SQL
