#!/usr/bin/env bash
# Smoke test of the demo image (step 9.6), as CI runs it: the container in DEMO_MODE against four
# Postgres databases owned by an ordinary role (as on Neon, where the owner is not a superuser).
#
#   infra/smoke-demo.sh <image> <postgres base URL without database, e.g. postgres://demo:demo@localhost:5432>
#
# The container runs under Render's free-plan limits (0.1 CPU, 512 MB; override with SMOKE_CPUS and
# SMOKE_MEMORY), so the boot and reset times it prints are measured under the same CPU quota.
# Checks: boots and seeds, serves the staff app, portal and oversight app, the demo routes answer,
# the memory stays under 512 MB, and a reset drops the schemas and starts a new log.
set -euo pipefail
image="$1"
pg="$2"
port=10000
base="http://127.0.0.1:${port}"
key() { openssl rand 32 | basenc --base64url | tr -d '='; }
token="$(openssl rand -hex 24)"

started=$(date +%s)
docker run -d --name saakshi-smoke --network host \
  --cpus "${SMOKE_CPUS:-0.1}" --memory "${SMOKE_MEMORY:-512m}" \
  -e MODE=cohosted -e DEMO_MODE=true -e PORT="${port}" -e LOG_LEVEL=info \
  -e PUBLIC_ORIGIN="${base}" -e SECURE_COOKIES=false \
  -e SEQUENCER_SECRET_KEY="$(key)" \
  -e WITNESS_SECRET_KEY_REGULATOR="$(key)" -e WITNESS_SECRET_KEY_AUDITOR="$(key)" \
  -e WITNESS_SECRET_KEY_FEDERATION="$(key)" \
  -e PII_ENC_KEY="$(key)" -e PII_HMAC_KEY="$(key)" -e DEMO_SEED="$(key)" \
  -e DEMO_RESET_TOKEN="${token}" \
  -e DATABASE_URL_COOP="${pg}/coop" \
  -e DATABASE_URL_W_REGULATOR="${pg}/w_regulator" \
  -e DATABASE_URL_W_AUDITOR="${pg}/w_auditor" \
  -e DATABASE_URL_W_FEDERATION="${pg}/w_federation" \
  "${image}" >/dev/null
trap 'docker logs saakshi-smoke 2>&1 | tail -40; docker rm -f saakshi-smoke >/dev/null' EXIT

for _ in $(seq 1 180); do
  curl -fsS "${base}/v1/health/live" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "${base}/v1/health/live"; echo
echo "boot (container start to healthy, includes migrations and the seed): $(($(date +%s) - started)) s"

log1="$(curl -fsS "${base}/v1/config" | jq -er 'select(.demoMode == true) | .logId')"
echo "demo log: ${log1}"
[ "$(curl -fsS "${base}/v1/demo" | jq '.personas | length')" = 11 ]
[ "$(curl -fsS "${base}/w/regulator/v1/checkpoint" | jq '.treeSize')" = 49 ]
curl -fsS "${base}/" | grep -q '<div id="root">'
curl -fsS "${base}/w/regulator/portal/" | grep -qi '<!doctype html>'
curl -fsS "${base}/w/auditor/oversight/" | grep -qi '<!doctype html>'
curl -fsS -X POST -H 'content-type: application/json' -d '{"persona":"teller1"}' \
  "${base}/v1/demo/login" | jq -e '.keyFile.keyId == "k_teller1"' >/dev/null

mem="$(docker stats --no-stream --format '{{.MemUsage}}' saakshi-smoke)"
echo "memory: ${mem}"
mib="$(echo "${mem}" | awk '{ v = $1; if (v ~ /GiB/) { sub(/GiB/, "", v); v *= 1024 } else { sub(/MiB/, "", v) }; print v }')"
awk -v m="${mib}" 'BEGIN { exit !(m < 512) }'

[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "${base}/v1/demo/reset")" = 401 ]
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "authorization: Bearer ${token}" \
  "${base}/v1/demo/reset")" = 202 ]
reset_at=$(date +%s)
for _ in $(seq 1 180); do
  log2="$(curl -fsS "${base}/v1/config" 2>/dev/null | jq -r '.logId' || true)"
  [ -n "${log2}" ] && [ "${log2}" != "${log1}" ] && break
  sleep 1
done
[ "${log2}" != "${log1}" ]
[ "$(curl -fsS "${base}/w/regulator/v1/checkpoint" | jq '.treeSize')" = 49 ]
echo "reset: ${log1} -> ${log2} in $(($(date +%s) - reset_at)) s"
mem="$(docker stats --no-stream --format '{{.MemUsage}}' saakshi-smoke)"
echo "memory after the reset: ${mem}"
echo "smoke test passed"
