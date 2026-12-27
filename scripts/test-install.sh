#!/bin/sh
# End-to-end check of the one-command install with a local image. Uses made-up
# data, a temporary folder and its own port; never contacts Meta.
#
#   docker build -t openbulkads:test . && sh scripts/test-install.sh openbulkads:test
set -eu

image="${1:?Usage: sh scripts/test-install.sh IMAGE [PORT]}"
port="${2:-3917}"
root=$(cd "$(dirname "$0")/.." && pwd)
label="label=com.docker.compose.project=openbulkads-quickstart"

# The compose project name is fixed: never touch a real installation.
if [ -n "$(docker ps -aq --filter "$label")$(docker volume ls -q --filter "$label")" ]; then
  echo "There is already an OpenBulkAds installation on this machine; not running." >&2
  exit 1
fi

dir=$(mktemp -d)
base="http://localhost:$port"
finish() {
  code=$?
  if [ -f "$dir/compose.yaml" ]; then
    [ "$code" -eq 0 ] || (cd "$dir" && docker compose logs --tail 60 app migrate) >&2 || true
    (cd "$dir" && docker compose down -v >/dev/null 2>&1) || true
  fi
  rm -rf "$dir"
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM

ok() { echo "ok - $1"; }
bad() { echo "not ok - $1" >&2; exit 1; }
install() {
  OPENBULKADS_DIR="$dir" OPENBULKADS_PORT="$port" OPENBULKADS_IMAGE="$image" OPENBULKADS_SKIP_PULL=1 \
    OPENBULKADS_COMPOSE_FILE="$root/deploy/quickstart/compose.yaml" sh "$root/install.sh"
}
bridge() { docker compose -f "$dir/compose.yaml" exec -T app node scripts/mcp-bridge.mjs "$1"; }
create_admin() {
  curl -s -o /dev/null -w '%{http_code}' -H "Origin: $base" -H 'Content-Type: application/json' \
    -d "{\"name\":\"Prueba\",\"email\":\"prueba@example.com\",\"password\":\"clave-de-prueba\",\"code\":\"$1\"}" "$base/api/setup/admin"
}

install >/dev/null
ok "installs and starts"
[ "$(ls -l "$dir/.env" | cut -c1-10)" = "-rw-------" ] || bad ".env is private"
ok ".env is private"

tools=$(echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | bridge operator)
case "$tools" in *'"name":"plan_campaign"'*) ;; *) bad "an agent can connect" ;; esac
case "$tools" in *'"name":"approve_run"'*|*'"name":"activate_ads"'*) bad "the operator key cannot approve" ;; esac
ok "an agent can connect and cannot approve"
if echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | bridge approver >/dev/null 2>&1; then bad "chat approval is off by default"; fi
ok "chat approval is off by default"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$base/api/mcp")" = 401 ] ||
  bad "the agent channel rejects requests without a key"
ok "the agent channel rejects requests without a key"

echo prueba > "$dir/files/prueba.txt"
chmod 755 "$dir"
docker compose -f "$dir/compose.yaml" exec -T app cat "$dir/files/prueba.txt" >/dev/null || bad "the files folder is readable"
if docker compose -f "$dir/compose.yaml" exec -T app touch "$dir/files/otro" 2>/dev/null; then bad "the files folder is read-only"; fi
ok "the files folder is readable and read-only"

code=$(sed -n 's/^SETUP_CODE=//p' "$dir/.env")
[ "$(create_admin codigo-equivocado)" = 403 ] || bad "/setup rejects a wrong code"
ok "/setup rejects a wrong code"
[ "$(create_admin "$code")" = 200 ] || bad "/setup accepts the right code"
[ "$(create_admin "$code")" = 403 ] || bad "/setup closes after the first administrator"
ok "/setup creates one administrator and closes"

before=$(cksum < "$dir/.env")
install >/dev/null
[ "$before" = "$(cksum < "$dir/.env")" ] || bad "running it again keeps the keys"
ok "running it again keeps the keys"
