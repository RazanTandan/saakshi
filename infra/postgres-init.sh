#!/bin/sh
# One database and one login per party, so a witness cannot read or write the cooperative's
# database or another witness's. Runs once, on the first start of an empty data volume.
# Checked 2026-12-26 with docker compose: each login can connect only to its own database.
set -eu

create() { # create <db> <user> <password>
  psql -v ON_ERROR_STOP=1 --username postgres <<SQL
CREATE ROLE $2 LOGIN PASSWORD '$3';
CREATE DATABASE $1 OWNER $2;
REVOKE ALL ON DATABASE $1 FROM PUBLIC;
SQL
}

create coop saakshi_coop "$COOP_DB_PASSWORD"
for w in regulator auditor federation; do
  create "w_$w" "saakshi_w_$w" "$WITNESS_DB_PASSWORD"
done
