#!/usr/bin/env bash
# Smoke test of a packaged release folder: starts it the way a user would (node start.mjs)
# and checks what a unit test cannot see: the standalone bundle boots, the MCP endpoint
# answers, the loopback guard holds, the security headers and the per-request CSP nonce survive
# the standalone build, the CLI (templates, new) works from the release, the HTML export carries
# its stylesheets and the npx launcher starts from the packaged package.json.
# Usage: bash scripts/smoke.sh <release dir>   (e.g. release/board-ai-ci)
# Listens on SMOKE_PORT, 3398 by default: never 3333 (the developer's own board) nor 3399 (e2e).
set -euo pipefail

dir="${1:?usage: smoke.sh <release dir>}"
port="${SMOKE_PORT:-3398}"
base="http://127.0.0.1:$port"
tmp="$(mktemp -d)"
log="$tmp/server.log"

# Whatever already answers on the port is not the release under test: every check below would pass
# against it (and "board.mjs new" would write into its boards). Refuse before starting anything.
if curl -sS -o /dev/null --max-time 2 "$base/" 2>/dev/null; then
  echo "smoke: $base already answers; stop that server or choose another SMOKE_PORT" >&2
  exit 1
fi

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
  if curl -fsS -o /dev/null "$base/" 2>/dev/null; then
    # An answer only counts if our server is still running: one that died (EADDRINUSE, say)
    # while another process grabbed the port must not pass.
    kill -0 "$server" 2>/dev/null || fail "port $port answered but the release server is not running"
    break
  fi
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
# proxy.ts must survive the standalone build: a per-request nonce policy that forbids framing.
grep -qi "^content-security-policy:.*'nonce-" <<<"$headers" || fail "CSP with a nonce missing"
grep -qi "^content-security-policy:.*frame-ancestors 'none'" <<<"$headers" || fail "CSP frame-ancestors missing"
echo "headers ok"

# The CLI runs from the release with its lib/ modules and templates/.
(cd "$dir" && node board.mjs templates) | grep -q '^incident' || fail "board.mjs templates did not list the templates"
(cd "$dir" && PORT="$port" node board.mjs new incident smoke-incident) >/dev/null || fail "board.mjs new failed"
echo "cli ok"

# The HTML export inlines the Astryx stylesheets read from node_modules: they must be in the release.
html="$(curl -fsS "$base/api/boards/smoke-incident/export?format=html")" || fail "HTML export failed"
grep -q -- '--spacing-4' <<<"$html" || fail "HTML export has no Astryx tokens (stylesheets missing from the release?)"
if grep -qi '<script' <<<"$html"; then fail "HTML export contains a script"; fi
echo "html export ok"

# The npx launcher runs from the release and forwards to the CLI.
# Compare the exact path: a loose match on "home" also passes with the per-user fallback
# (/home/runner/.local/share/board-ai on CI), so it would not catch an ignored BOARD_HOME.
data_dir="$(cd "$dir" && BOARD_HOME="$tmp/home" node bin/board-ai.mjs data-dir)" || fail "bin/board-ai.mjs data-dir failed"
[ "$data_dir" = "$tmp/home" ] || fail "bin/board-ai.mjs data-dir printed $data_dir, not BOARD_HOME ($tmp/home)"
grep -q '"bundleDependencies"' "$dir/package.json" || fail "release package.json is not the npm package"
echo "launcher ok"

# Every answer above came from the release server only if it is still the one listening.
kill -0 "$server" 2>/dev/null || fail "release server exited during the checks"
