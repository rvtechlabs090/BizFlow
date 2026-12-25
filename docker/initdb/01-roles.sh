#!/bin/sh
# Runs once on first container start (empty data dir). Passwords come from the container env.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_password="$BIZOS_MIGRATOR_PASSWORD" \
  -v app_password="$BIZOS_APP_PASSWORD" \
  -v db_name="${BIZOS_DB_NAME:-bizos}" \
  -f /docker-entrypoint-roles/roles.sql
