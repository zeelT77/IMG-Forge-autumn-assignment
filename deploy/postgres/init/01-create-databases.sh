#!/bin/bash
# Creates one database and one login user per service. PostgreSQL runs this the
# first time the container starts with an empty volume. When a new service is added
# later, run it again by hand. It skips what is already there:
#   docker compose exec postgres bash /docker-entrypoint-initdb.d/01-create-databases.sh
set -euo pipefail

create_service_db() {
  local db="$1" user="$2" password="$3"
  if [ "$(psql -At --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "SELECT 1 FROM pg_database WHERE datname = '${db}'")" = 1 ]; then
    echo "Database '$db' is already there"
    return
  fi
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
create_service_db chat     chat_svc     "$CHAT_DB_PASSWORD"
