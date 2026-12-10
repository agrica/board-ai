#!/usr/bin/env bash
# Smoke test of a packaged release folder: starts it the way a user would (node start.mjs)
# and checks what a unit test cannot see: the standalone bundle boots, the MCP endpoint
# answers, the loopback guard holds and the security headers survive the standalone build.
# Usage: bash scripts/smoke.sh <release dir>   (e.g. release/board-ai-ci)
set -euo pipefail

dir="${1:?usage: smoke.sh <release dir>}"
port="${SMOKE_PORT:-3333}"
base="http://127.0.0.1:$port"
tmp="$(mktemp -d)"
log="$tmp/server.log"

# A fresh data dir so the test never reads or writes a developer's boards.
(cd "$dir" && BOARD_DATA_DIR="$tmp/boards" BOARD_HISTORY_DB="$tmp/history.sqlite" PORT="$port" exec node start.mjs) >"$log" 2>&1 &
server=$!

fail() {
  echo "smoke: $1" >&2
  echo "--- server log ---" >&2
  cat "$log" >&2 || true
  exit 1
}
trap 'kill "$server" 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "$base/" 2>/dev/null && break
  kill -0 "$server" 2>/dev/null || fail "server exited during startup"
  sleep 1
done

curl -fsS -o /dev/null "$base/" || fail "home page did not answer 2xx"
echo "home ok"

init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
mcp="$(curl -fsS -X POST "$base/api/mcp" \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d "$init")" || fail "MCP initialize request failed"
grep -q '"serverInfo"' <<<"$mcp" || fail "MCP initialize returned no serverInfo: $mcp"
echo "mcp ok"

# DNS rebinding protection: a non-loopback Host must be refused.
code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: evil.example' "$base/")" || fail "host guard request failed"
[ "$code" = 403 ] || fail "host guard returned $code instead of 403"
echo "host guard ok"

headers="$(curl -fsS -o /dev/null -D - "$base/")" || fail "header request failed"
grep -qi '^x-frame-options: *DENY' <<<"$headers" || fail "X-Frame-Options DENY missing"
echo "headers ok"
