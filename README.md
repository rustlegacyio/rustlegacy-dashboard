# Rust Legacy dashboard

The web dashboard used to run the official [Rust Legacy](https://rustlegacy.io) servers on s&box: live players and map,
activity and chat logs, kills and raids, machine health, announcements to players, Discord alerts. Any Rust Legacy
server owner can host their own.

Next.js (App Router, TypeScript, Tailwind v4), SQLite, Node 22. The UI is in English, French, German, Spanish, Portuguese and Russian.

> [!WARNING]
> **The dashboard has no login of its own.** Anyone who can reach it can read your logs, post announcements and chat
> to your players, and create or delete server tokens. Always put it behind an authenticating proxy (Cloudflare Access,
> oauth2-proxy, Authelia, your reverse proxy's basic auth...) and never expose its port directly. See [Access](#access)
> for the paths the game servers must still reach.

## Commands

```
npm install --ignore-scripts # better-sqlite3 ships prebuilt binaries; without the flag npm tries to compile it
cp .env.example .env.local   # then fill in the variables
npm run dev                  # development, http://localhost:3000
npm run seed-demo            # demo mode: fake data in $DATA_DIR/dashboard.db (./data by default)
npm test                     # unit tests (Vitest)
npx tsc --noEmit             # type check
npm run build                # production build (standalone), then copies the static files
npm start                    # production server (node .next/standalone/server.js), port 3000
npm run e2e                  # end-to-end tests (Playwright)
```

Demo mode: `npm run seed-demo`, then `npm run dev`. The "Sample data" banner shows until real data arrives; the script
refuses to write into a database that already holds real data.

## Production

`npm start` runs the standalone server built by `npm run build`. It does not read `.env.local`: export `INGEST_TOKEN`
and `DATA_DIR` in the environment, and optionally `PORT` (3000) and `HOSTNAME`.

## End-to-end tests

`npm run e2e` builds the app and starts it from the standalone build on port 3100 (`E2E_PORT` to change it), with a
temporary data folder filled by the demo mode and throwaway secrets (`tests/e2e/env.ts`, `tests/e2e/serve.ts`). No real
data folder is touched. `E2E_SKIP_BUILD=1` reuses the existing build.

Playwright 1.64 expects its own Chromium (`npx playwright install chromium`). To use a Chromium already on the machine:
`PW_CHROMIUM_PATH=/path/to/chrome npm run e2e` (add `PW_NO_SANDBOX=1` if the browser runs as root).

## Docker

```
docker build -t rl-dashboard .
docker run --rm -p 127.0.0.1:3000:3000 \
  -e INGEST_TOKEN=... \
  -v rl-data:/data rl-dashboard
curl localhost:3000/api/health   # {"ok":true}
```

The image (Node 22, Debian slim) runs the standalone server as the non-root user `node`. `DATA_DIR=/data` is a volume:
keep it to keep the database. A host folder mounted on `/data` must be writable by uid 1000 (named volume, or
`chown 1000:1000`). No secret is baked into the image: `INGEST_TOKEN` comes from the environment at launch. The image
checks `/api/health` every 30 s (200 only if the database opens, 503 otherwise). Google Fonts must be reachable at build
time.

## Environment variables

| Variable | Purpose |
| -------- | ------- |
| `INGEST_TOKEN` | Bearer token of the VPS agent for `POST /api/ingest` (not needed without the agent: game servers each get their own token, created in Servers) |
| `DATA_DIR` | folder of the SQLite database and its backups (`./data` in development, `/data` in the image) |
| `ALERT_WEBHOOK_URL` | (optional) private Discord webhook for ops alerts, see [Alerts](#alerts); nothing is sent without it |
| `DISCORD_BOT_TOKEN`, `DISCORD_STATUS_CHANNEL_ID`, `DISCORD_COUNTER_CHANNEL_ID` | (optional) public player counter on Discord, see [Discord counter](#discord-counter) |
| `DISCORD_ALERTS_BOT_TOKEN`, `DISCORD_PUBLIC_KEY` | (optional) raid alerts by DM, see [Discord raid alerts](#discord-raid-alerts) |
| `TELEMETRY_ENABLED` | `1` on the official dashboard only: opens `POST /api/telemetry` and the "Community" section of Servers; otherwise the endpoint answers 404 |
| `SITE_FEED_URL`, `SITE_FEED_TOKEN` | official dashboard only: public snapshot (counts and curves, no names or SteamIDs) pushed to rustlegacy.io every 60 s |
| `PORT`, `HOSTNAME` | listen address of the production server (3000; `0.0.0.0` in the image) |

See `.env.example`. Never commit real values.

## Host your own dashboard

Any Rust Legacy server can send its data to its own dashboard, with no agent and no Linux: the game server makes the
requests itself.

1. Run the image (see [Docker](#docker)) with a volume on `/data`. `INGEST_TOKEN` is only for the VPS agent; leave
   `TELEMETRY_ENABLED` unset.
2. Protect the UI with an authenticating proxy (see [Access](#access)), letting `/api/v2/ingest` and `/api/health` through.
3. Give the dashboard a **domain name**: s&box refuses IP addresses and private networks. Locally, localhost is only
   accepted on ports 80, 443, 8080 or 8443 (`next dev -p 8080` to test).
4. On the Servers page, "Add a server": name and region. The token is shown once, with the two lines to paste into the game
   server's config:

```
rl_dashboard_url https://my-dashboard.example.com
rl_dashboard_token rl_...
```

The server sends its lines every 5 s and gets the dashboard's announcements and messages in the response. If the
dashboard is unreachable, it keeps up to 5,000 lines and retries (5 s to 60 s). If its token is refused (401), it stops
until `rl_dashboard_url` or `rl_dashboard_token` changes. "New token" in Servers revokes the old one at once.

Lines sent: game events (`[Activity]`, `[Bot]`, `[Stats]`...) and the game's server-side warnings and errors (world save,
Hall of Fame, console commands), shown with a `Warning:` / `Error:` prefix on the Logs page. s&box engine errors and
uncaught exceptions stay in the server console: the game's code cannot read the engine's log stream.

Telemetry (optional, off by default): `rl_telemetry 1` sends the official dashboard the server's name, version, players
and slots, uptime and next wipe every 5 min, for the community server list. No SteamIDs, no events.

## Access

The app has no login: put an authenticating proxy in front of it. The official dashboard uses Cloudflare Zero Trust
(Access) through a Cloudflare tunnel, so its origin has no open port.

These paths must bypass the proxy's login (they check their own token, or none):

| Path | Who calls it | Auth |
| ---- | ------------ | ---- |
| `/api/v2/ingest` | game servers | the server's token from the Servers page |
| `/api/ingest`, `/api/agent/announcements` | the VPS agent | `INGEST_TOKEN` |
| `/api/discord/relay`, `/api/discord/interactions` | game servers, Discord | none / Discord signature (only with raid alerts) |
| `/api/telemetry` | game servers | none, open only with `TELEMETRY_ENABLED=1` |
| `/api/health` | health checks | none |

If the origin's port is reachable from the Internet without the proxy, the whole dashboard is public.

## Alerts

With `ALERT_WEBHOOK_URL`, the server checks the state every 60 s and posts in a private Discord channel: agent silent for
more than 5 min, game service down, disk above 90 %, service restart (the `restarts` counter goes up). Each incident is
posted once, then "✅ recovered" when it clears; a failed post is retried the next minute. The state lives in the
`alert_state` table.

To create the webhook: in Discord, private channel → Edit channel → Integrations → Webhooks → New webhook → Copy webhook
URL, then put it in `ALERT_WEBHOOK_URL`. The URL is a secret: never commit or log it.

## Discord counter

With `DISCORD_BOT_TOKEN`, the server posts the number of players in game every 60 s (sbox.game counter, all servers):

- `DISCORD_STATUS_CHANNEL_ID`: a single message, edited in place, with the counter, the 24 h peak, the players per
  official server (non-archived servers in Servers) and the last 24 h curve (a PNG drawn by the server and attached:
  Discord fetches nothing from the dashboard). The bot must be able to view the channel, send messages, attach files,
  embed links and read history. After a restart it finds its message among the channel's last 20: keep the channel
  read-only for everyone else.
- `DISCORD_COUNTER_CHANNEL_ID`: a channel (a locked voice channel, say) renamed "🎮 12 in game". Discord allows 2 renames
  per 10 min: the name lags by 5 min at most. The bot needs "Manage Channels" on it.

Each channel is optional. If sbox.game does not answer, nothing changes. The token is a secret: never commit or log it.

## Discord raid alerts

With `DISCORD_ALERTS_BOT_TOKEN` (or `DISCORD_BOT_TOKEN`) and `DISCORD_PUBLIC_KEY` (public key of the same Discord
application, developer portal → General Information), the dashboard relays raid alerts from game servers (convar
`rl_discord_alerts`, on by default):

- in game, `/discord` gives an 8-character code valid for 10 min (`POST /api/discord/relay`, `kind: code`);
- on Discord, `/link CODE` links the account to the SteamID, for that server only (table `discord_links`, key SteamID +
  the server's `install_id`); the bot sends a test DM right away; `/unlink` removes all of the account's links;
- on each raid (explosive damage or a destroyed piece or door, at most once per 5 min per base on the game side), the
  server sends the owners' SteamIDs (`kind: raid`); linked owners get a DM, at most one per 10 min per server.

The relay has no token: a server can only write to players who typed `/discord` on it. The bot must share a Discord
server with the player to DM them.

Setup: set the application's Interactions Endpoint URL to `https://<your-dashboard>/api/discord/interactions` (Discord
checks the signature when you save it), let `/api/discord/relay` and `/api/discord/interactions` bypass your proxy, and
invite the bot to your Discord (scope `bot applications.commands`, no permissions). The dashboard registers `/link` and
`/unlink` at each start.

## VPS agent

`agent/` holds the Python agent (standard library, Python >= 3.10) for Linux servers run as systemd units `rl@1`,
`rl@2`... It reads `journalctl -u rl@1 -u rl@2 -f -o json`, sends batches (200 lines or 2 s, body <= 900 KB) to
`POST /api/ingest` and adds a machine sample every 15 s; this is what fills the Machine page. It opens no port. It also
polls `GET /api/agent/announcements` every 5 s (Bearer token): messages typed in the "Announcement to players" panel of the
Live screen are written as `server.announce "text"` into the server's console pipe `/run/rl/<n>.in`, then acknowledged;
a message not picked up within 10 min expires.

- Tests: `python3 -m unittest discover -s agent/tests -v`.
- Install (once, as root on the VPS): copy the contents of `agent/install.sh` into a file, run
  `sudo DASHBOARD_URL=https://... bash install.sh` and type the token when asked (no echo). Do not paste the script into
  an interactive root shell, and do not put the token on the command line (it would end up in `sudo`'s arguments and the
  shell history). To update: copy the new version into a file and run `sudo bash install.sh` again (the installed URL
  and token are kept). It creates the `rl-agent` user, `/opt/rl-agent/rl_agent.py`, `/etc/rl-agent.env` (0600) and
  `rl-agent.service`; it does not touch the game services. Logs: `journalctl -u rl-agent -n 20`.
- `install.sh` is generated: after any change to `rl_agent.py` or `install.sh.in`, run `python3 agent/build_install.py`
  (a test checks that the embedded copy matches `rl_agent.py`).
- Variables: `DASHBOARD_URL` (https required, except localhost or `RL_AGENT_ALLOW_HTTP=1`), `INGEST_TOKEN`,
  `RL_AGENT_STATE` (default `/var/lib/rl-agent/state.json`), `RL_AGENT_BACKFILL=1` (first start without state: read
  back the last 24 h instead of starting at the end of the journal).
- Failures: network errors, HTTP 5xx, 429 and 401 are retried (1 s, 2 s, ... 60 s) without moving the cursor; 400/413
  split the batch in two to isolate a rejected line, which is then logged and dropped.

## Contributing

Issues and pull requests are welcome. Run `npm test`, `npx tsc --noEmit` and, for UI changes, `npm run e2e` before
opening a PR. The design system is described in `design.md`.

## License

MIT, see [LICENSE](LICENSE). The map image `public/map/island.png` is rendered from Rust Legacy game data and is not
covered by the MIT license.
