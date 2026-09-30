#!/usr/bin/env bash
# SLO gate (OMCP-902): start a real gateway on the current database, run the k6 search scenario against it and
# fail when a threshold is crossed. Used by CI and runnable locally:
#
#   DATABASE_URL=... DATABASE_ADMIN_URL=... REDIS_URL=... K6=/path/to/k6 infra/k6/run-slo.sh
#
# Expects a built repo (`pnpm build`) and a migrated database with the published connectors
# (`pnpm --filter @onemcp/db exec prisma migrate deploy` and `pnpm connector:publish`).
set -euo pipefail
cd "$(dirname "$0")/../.."

K6="${K6:-k6}"
PORT="${SLO_GATEWAY_PORT:-4090}"
KEY="${SLO_API_KEY:-slo-$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')}"
LOG="$(mktemp)"

: "${DATABASE_URL:?}" "${REDIS_URL:?}"
export GATEWAY_PORT="$PORT" GATEWAY_DEV_API_KEY="$KEY" LOG_LEVEL=warn EMBEDDINGS_PROVIDER="${EMBEDDINGS_PROVIDER:-hash}"
export GATEWAY_ORG_RPS=100000 GATEWAY_KEY_RPS=100000

# The dev key resolves to an org by slug; a freshly migrated database has none, so create it.
export GATEWAY_DEV_ORG_SLUG="${SLO_ORG_SLUG:-slo}"
node --input-type=module -e "
import { createDb, withSystem } from './packages/db/dist/index.js';
const db = createDb({ url: process.env.DATABASE_URL, max: 1 });
await withSystem(db, 'slo org', (tx) => tx.org.upsert({
  where: { slug: process.env.GATEWAY_DEV_ORG_SLUG },
  update: {},
  create: { name: 'SLO', slug: process.env.GATEWAY_DEV_ORG_SLUG },
}));
await db.\$disconnect();
"

node --enable-source-maps apps/gateway/dist/main.js >"$LOG" 2>&1 &
GW=$!
trap 'kill "$GW" 2>/dev/null || true; wait "$GW" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT/readyz" >/dev/null 2>&1; then READY=1; break; fi
  if ! kill -0 "$GW" 2>/dev/null; then echo "gateway exited during startup:"; cat "$LOG"; exit 1; fi
  sleep 1
done
if [ "${READY:-0}" != 1 ]; then echo "gateway not ready after 60 s:"; cat "$LOG"; exit 1; fi

# One real request first: a wrong key, org or catalog would otherwise show up as a wall of failures.
PROBE="$(curl -sS -X POST "http://127.0.0.1:$PORT/mcp" \
  -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"onemcp_search","arguments":{"query":"ethereum gas price now"}}}')"
# The tool result is JSON inside a JSON string, so look for the word, and refuse an error result.
if echo "$PROBE" | grep -q '"isError":true' || ! echo "$PROBE" | grep -q 'results'; then
  echo "probe search failed (auth, org or catalog problem), not running the load test:"; echo "$PROBE" | head -c 600; echo; cat "$LOG" | tail -20
  exit 1
fi

echo "gateway up on :$PORT, running k6 (${SCENARIOS:-search} for ${DURATION:-30s})"
"$K6" run --quiet \
  -e ONEMCP_URL="http://127.0.0.1:$PORT/mcp" \
  -e ONEMCP_API_KEY="$KEY" \
  -e SCENARIOS="${SCENARIOS:-search}" \
  -e DURATION="${DURATION:-30s}" \
  infra/k6/gateway.js
