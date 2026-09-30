#!/usr/bin/env bash
# OMCP-002/902: job-scoped public service containers, independent of the runner's credential store.
set -euo pipefail

: "${DOCKER_CONFIG:?Set a job-specific Docker config directory}"
: "${CI_SERVICE_TAG:?Set a unique run-attempt-job tag}"
[[ "$CI_SERVICE_TAG" =~ ^[a-zA-Z0-9_-]{1,100}$ ]] || { echo 'Invalid CI service tag' >&2; exit 2; }
LABEL="io.onemcp.ci.run=$CI_SERVICE_TAG"

cleanup() {
  local ids
  ids="$(docker ps -aq --filter "label=$LABEL")"
  if [ -n "$ids" ]; then
    while IFS= read -r id; do docker rm -f "$id" >/dev/null; done <<< "$ids"
  fi
}

case "${1:-}" in
  stop) cleanup; exit 0 ;;
  start) : "${GITHUB_ENV:?Set the environment output file}" ;;
  *) echo 'Usage: services.sh start|stop' >&2; exit 2 ;;
esac

umask 077
mkdir -p "$DOCKER_CONFIG"
# This directory belongs to this job; never change ~/.docker/config.json or any credential helper.
printf '%s\n' '{"auths":{}}' > "$DOCKER_CONFIG/config.json"
trap 'status=$?; if [ "$status" -ne 0 ]; then cleanup; fi' EXIT

# The initialization server accepts Unix sockets only; TCP readiness waits for the final server.
pg="$(docker run -d --rm --name "onemcp-ci-pg-$CI_SERVICE_TAG" --label "$LABEL" \
  -e POSTGRES_USER=onemcp -e POSTGRES_PASSWORD=onemcp -e POSTGRES_DB=onemcp \
  -p 127.0.0.1::5432 --health-cmd 'pg_isready -h 127.0.0.1 -U onemcp -d onemcp' \
  --health-interval 2s --health-timeout 3s --health-retries 30 pgvector/pgvector:pg17)"
redis="$(docker run -d --rm --name "onemcp-ci-redis-$CI_SERVICE_TAG" --label "$LABEL" \
  -p 127.0.0.1::6379 --health-cmd 'redis-cli ping' \
  --health-interval 2s --health-timeout 3s --health-retries 30 redis:7-alpine)"

for id in "$pg" "$redis"; do
  healthy=false
  for _ in $(seq 1 60); do
    state="$(docker inspect --format '{{.State.Health.Status}}' "$id")"
    if [ "$state" = healthy ]; then healthy=true; break; fi
    if [ "$state" = unhealthy ]; then break; fi
    sleep 1
  done
  if [ "$healthy" != true ]; then echo 'CI service failed its health check' >&2; exit 1; fi
done

pg_port="$(docker port "$pg" 5432/tcp)"
redis_port="$(docker port "$redis" 6379/tcp)"
[[ "$pg_port" =~ ^127\.0\.0\.1:([0-9]+)$ ]] || { echo 'Invalid Postgres port mapping' >&2; exit 1; }
pg_port="${BASH_REMATCH[1]}"
[[ "$redis_port" =~ ^127\.0\.0\.1:([0-9]+)$ ]] || { echo 'Invalid Redis port mapping' >&2; exit 1; }
redis_port="${BASH_REMATCH[1]}"


docker exec -i "$pg" psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -U onemcp -d onemcp < infra/postgres/init.sql
# Test host connectivity too: Docker Desktop can report healthy containers with broken port forwarding.
node --input-type=module - "$pg_port" "$redis_port" <<'JS'
import { connect } from 'node:net';
for (const port of process.argv.slice(2)) {
  await new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: Number(port) });
    socket.setTimeout(5000, () => { socket.destroy(); reject(new Error('CI service port is unreachable from runner')); });
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('error', () => { socket.destroy(); reject(new Error('CI service port is unreachable from runner')); });
  });
}
JS

# These are isolated, disposable CI credentials, not deployment secrets.
cat >> "$GITHUB_ENV" <<ENV
CI_POSTGRES_ID=$pg
DATABASE_URL=postgresql://onemcp_app:onemcp_app@127.0.0.1:$pg_port/onemcp
DATABASE_ADMIN_URL=postgresql://onemcp:onemcp@127.0.0.1:$pg_port/onemcp
REDIS_URL=redis://127.0.0.1:$redis_port
TEST_DATABASE_URL=postgresql://onemcp_app:onemcp_app@127.0.0.1:$pg_port/onemcp_test
TEST_DATABASE_ADMIN_URL=postgresql://onemcp:onemcp@127.0.0.1:$pg_port/onemcp_test
TEST_REDIS_URL=redis://127.0.0.1:$redis_port/1
ENV

