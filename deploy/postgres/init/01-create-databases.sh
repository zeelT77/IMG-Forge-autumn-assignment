#!/bin/bash
# Runs ONCE, the first time the postgres container starts with an empty volume.
# Creates one database and one login user per service.
set -euo pipefail

create_service_db() {
  local db="$1" user="$2" password="$3"
  echo "Creating database '$db' owned by '$user'"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<EOSQL
CREATE USER ${user} WITH PASSWORD '${password}';
CREATE DATABASE ${db} OWNER ${user};
-- Nobody else may connect: tracker_svc cannot open the identity database, and so on.
REVOKE ALL ON DATABASE ${db} FROM PUBLIC;
EOSQL
}

create_service_db identity identity_svc "$IDENTITY_DB_PASSWORD"
create_service_db tracker  tracker_svc  "$TRACKER_DB_PASSWORD"
# chat (28 Dec): add  create_service_db chat chat_svc "$CHAT_DB_PASSWORD"
