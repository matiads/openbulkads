# Installing OpenBulkAds (instructions for AI agents)

You are installing OpenBulkAds, a self-hosted tool that lets an AI agent create Meta ads in bulk, on the user's machine with Docker. You install it, connect yourself over MCP, and hand the browser steps to the human. Follow these steps in order, run the checks, and stop at the first failure. The human-facing guide (Spanish) is [docs/deploy.md](docs/deploy.md).

## Rules

- **Never print, log, paste or commit secret values.** `~/openbulkads/.env` holds the database password, the encryption key and the agent keys. Do not `cat` it. To list keys safely use `sed 's/=.*/=<hidden>/' .env`. To check a file did not change, compare a hash (`sha256sum .env`).
- **Do not run `docker compose down -v`** or delete `~/openbulkads`: that destroys the database. Only the human decides that.
- **Do not open `/setup` yourself and do not create the administrator.** The human must do it (step 5). The setup link printed by the installer is the one exception to the rule above: give it to the human, and to nobody else.
- Do not change the defaults (`OPENBULKADS_BIND=127.0.0.1`) unless the human asked for access from other devices.
- **Only connect the `operator` role.** Create the approver key (`OPENBULKADS_CHAT_APPROVAL=1`) or turn on `MCP_STATUS_CHANGES` only if the human explicitly asks to approve loads or switch ads on and off from the chat.
- Messages shown to the human by the installer are in Spanish (Rioplatense). Keep talking to the human in their language.

## 1. Check prerequisites

```bash
docker --version                 # expected: Docker version 2x.x.x or newer
docker compose version           # expected: Docker Compose version v2.x.x (v2 or newer)
docker info >/dev/null && echo docker-ok   # expected output: docker-ok
```

- `docker: command not found` or no `compose` subcommand: ask the human to install Docker (https://docs.docker.com/get-docker/). Do not install it unprompted.
- `docker info` fails with "permission denied": do not use `sudo` for the installer (HOME becomes /root, variables are dropped); ask the human to add their user to the `docker` group (`sudo usermod -aG docker $USER`, then re-login or `newgrp docker`) and rerun.

Optional: check the port is free (default 3000): `ss -ltn | grep ':3000 '` should print nothing. If it is taken, pick another and pass `OPENBULKADS_PORT=<port>` below.

## 2. Decide the options with the human (only if non-default)

| Variable | Meaning | Default |
| --- | --- | --- |
| `OPENBULKADS_DIR` | install directory | `~/openbulkads` |
| `OPENBULKADS_PORT` | host port | `3000` |
| `OPENBULKADS_BIND` | host address it listens on | `127.0.0.1` |
| `OPENBULKADS_URL` | exact URL the human types in the browser (becomes `BETTER_AUTH_URL`) | `http://localhost:<port>` |
| `OPENBULKADS_VERSION` | image tag | `latest` |
| `OPENBULKADS_AGENT` | `0` turns the agent channel off, `1` back on | on |
| `OPENBULKADS_CHAT_APPROVAL` | `1` also creates the approver key | off |

For access from other devices (for example over Tailscale) set `OPENBULKADS_BIND` to the Tailscale IP and `OPENBULKADS_URL` to the address the human will use. Login only works from that exact origin; plain `http://` is fine on `localhost` and on a private network.

## 3. Run the installer

```bash
curl -fsSL https://raw.githubusercontent.com/matiads/openbulkads/main/install.sh | sh
# with options:
# curl -fsSL https://raw.githubusercontent.com/matiads/openbulkads/main/install.sh | OPENBULKADS_PORT=3500 sh
```

Expected: exit code 0 and, near the end, `Listo, OpenBulkAds está funcionando.` followed by the personal setup link (`<url>/setup#codigo=…`) and the command that connects an agent. The installer already waits for readiness. Re-running it is safe: an existing `.env` is kept and secrets are not rotated.

If it exits non-zero, read the `Error:` line (Spanish), fix the cause and rerun. For startup failures run `cd ~/openbulkads && docker compose logs --tail 100 app` (do not forward `.env`).

## 4. Verify

```bash
cd ~/openbulkads
docker compose ps -a
```

Expected: `postgres` and `app` are `running` (`healthy`); `migrate` and `media-init` show `exited (0)`.

```bash
curl -fsS http://127.0.0.1:3000/api/ready
```

Expected body: `{"ready":true,"database":true,"media":true}` (use your port/bind address). If `database` or `media` is `false`, check `docker compose logs app`.

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/setup
```

Expected: `200` (an HTTP redirect such as `307` also means the app is serving).

Check that the secrets file is private without reading it: `stat -c '%a' ~/openbulkads/.env` should print `600`.

## 5. Hand the browser steps to the human

Send the human the setup link and ask them, in their language, to:

1. Open the link and create their administrator. Whoever opens it first keeps the installation, so it should not be shared.
2. Paste their Meta token when asked. How to get one: [docs/meta-token.md](docs/meta-token.md) (Spanish).
3. Choose which ad accounts to use. You can only reach the accounts they choose.

If they lose the link, they can read `SETUP_CODE` in `~/openbulkads/.env` themselves and type it in `/setup`. Do not ask them to paste any secret back to you.

## 6. Connect yourself (MCP)

With Claude Code:

```bash
claude mcp add --scope user openbulkads -- docker compose -f "$HOME/openbulkads/compose.yaml" exec -T app node scripts/mcp-bridge.mjs operator
```

With another client, register the same command as a stdio MCP server (JSON example in [docs/mcp.md](docs/mcp.md#conectar-tu-agente)). The key stays inside the container; do not copy it into your configuration.

Check the connection without touching Meta:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | docker compose -f "$HOME/openbulkads/compose.yaml" exec -T app node scripts/mcp-bridge.mjs operator | grep -o '"name":"plan_campaign"'
```

Expected: `"name":"plan_campaign"`. It works before the human finishes step 5; the tools that read ad accounts need it done. New MCP servers usually load in a new session: tell the human if they must restart you.

## 7. Before the first load

- Read the instructions the server sends when you connect. They hold the working rules.
- Local files must be inside `~/openbulkads/files`, passed as absolute paths. On Linux they must be readable by other users (`chmod -R a+rX ~/openbulkads/files`).
- Always show the human the full `preview` from `plan_campaign`. They approve in the panel, under **Historial**. Everything is created paused.
- Never repeat a write after an unclear answer: check it with `get_run`.

## 8. Leave the human with

- A reminder to back up `~/openbulkads/.env` somewhere private. Without `TOKEN_ENCRYPTION_KEY` the stored Meta tokens cannot be decrypted.
- Useful commands (inside `~/openbulkads`): `docker compose logs -f`, update by running the installer again, stop with `docker compose down`.

## Optional: check that re-running changes nothing

```bash
cd ~/openbulkads && h=$(sha256sum .env)
curl -fsSL https://raw.githubusercontent.com/matiads/openbulkads/main/install.sh | sh
[ "$h" = "$(sha256sum .env)" ] && echo secrets-unchanged
```

Expected last line: `secrets-unchanged`. When upgrading from 0.2.0 or older, the first run adds the agent key and files folder, so compare from the second run on.
