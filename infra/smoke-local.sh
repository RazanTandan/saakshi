#!/usr/bin/env bash
# The CI container smoke test on a machine that has only Docker (Linux, macOS or Windows with
# Docker Desktop): builds the image, starts Postgres 17 with four empty databases owned by an
# ordinary role (as on Neon), and runs infra/smoke-demo.sh inside a container that has bash, curl,
# jq and openssl. Everything shares the Docker host's network, as the CI job does; on Docker
# Desktop that is its Linux VM, so nothing is published on the machine's own ports.
#
#   infra/smoke-local.sh            # build saakshi:local, then test it
#   SKIP_BUILD=1 infra/smoke-local.sh
#
# Removes its containers when it ends. Uses port 5432 and 10000 on the Docker host.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows: pass /var/run/docker.sock through unchanged
root="$(cd "$(dirname "$0")/.." && pwd)"
if command -v cygpath >/dev/null 2>&1; then root="$(cygpath -m "${root}")"; fi
infra="${root}/infra"
image=saakshi:local

cleanup() { docker rm -f saakshi-smoke-pg >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

if [ -z "${SKIP_BUILD:-}" ]; then
  docker build -t "${image}" "${root}"
fi

docker run -d --name saakshi-smoke-pg --network host -e POSTGRES_PASSWORD=postgres postgres:17 >/dev/null
for _ in $(seq 1 60); do
  docker exec saakshi-smoke-pg pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break
  sleep 1
done
psql() { docker exec saakshi-smoke-pg psql -U postgres -h 127.0.0.1 -qc "$1"; }
psql "create role demo login password 'demo'"
for db in coop w_regulator w_auditor w_federation; do
  psql "create database ${db} owner demo"
done

docker run --rm --network host \
  -e SMOKE_CPUS -e SMOKE_MEMORY \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "${infra}:/infra:ro" \
  docker:cli sh -c 'apk add -q bash curl jq openssl coreutils >/dev/null &&
    bash /infra/smoke-demo.sh saakshi:local postgres://demo:demo@127.0.0.1:5432'
