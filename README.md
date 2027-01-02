<div align="center">

<img src=".github/assets/banner.jpg" alt="Rust Legacy server dashboard" width="100%">

<br>

[![CI](https://github.com/rustlegacyio/rustlegacy-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/rustlegacyio/rustlegacy-dashboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-d0452c)](LICENSE)
[![Discord](https://img.shields.io/badge/discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/4ASt3cURrD)
[![Play on s&box](https://img.shields.io/badge/play-s%26box-f2eade?logo=steam&logoColor=white&labelColor=1b1b1b)](https://sbox.game/redfive/rustlegacy)
<br>
![Next.js](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)

**[🌐 Website](https://rustlegacy.io)** · **[🎮 Play](https://sbox.game/redfive/rustlegacy)** · **[💬 Discord](https://discord.gg/4ASt3cURrD)** · **[🧩 Plugins](https://github.com/rustlegacyio/rustlegacy-plugins)** · **[☕ Ko-fi](https://ko-fi.com/redfive59)**

</div>

The web dashboard that runs the official **[Rust Legacy](https://rustlegacy.io)** servers on s&box: who is online and
where, what happened on the island, how the machines are doing, and a way to talk to players. Any Rust Legacy server
owner can host their own, with one Docker container and two lines in the server config.

<div align="center">
<img src=".github/assets/screenshots/live.jpg" alt="Live screen: servers, players online, 24 h curve" width="100%">
<sub>Live screen, with demo data (<code>npm run seed-demo</code>)</sub>
</div>

## ✨ Features

| Screen | What you get |
| --- | --- |
| 📡 **Live** | Players online per server, 24 h curve, peaks, wipes, memory, restarts |
| 🗺️ **Map** | Deaths, kills, buildings, player and bot positions, bases; points or heat map, 1 h to 30 days |
| 📜 **Activity & logs** | Every join, kill, build, death and chat line, searchable by player, name or SteamID |
| 🏆 **Players** | Ranking by play time, kills, deaths and building, with a page per player |
| 🦾 **Bots** | Every AI survivor: active, in combat, dead or respawning, and what it did |
| 📝 **Feedback** | Bug reports and ideas sent by players from the game, with a read/unread inbox |
| 🛡️ **Moderation** | One ban form opened from any report, chat or log line (server or whole game), every ban in one list, admins and moderators of each server |
| 📈 **Stats** | Game-wide numbers from sbox.game: players, play time, sessions, votes |
| 💬 **Chat** | Read the in-game chat and whispers, answer as Admin, announce to every server |
| 🖥️ **Machine** | Memory, CPU, disk and game services of your Linux box (with the optional agent) |
| 🔔 **Alerts** | Discord webhook when a server goes down or slows down, a disk or the memory runs out, or a service restarts |
| 🤖 **Discord** | Live player counter, and raid alerts sent to players by DM (`/link` in Discord) |
| 🌍 **6 languages** | English, French, German, Spanish, Portuguese, Russian; dark and light themes |

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src=".github/assets/screenshots/map.jpg" alt="Map with deaths, kills, buildings and players"><br><sub>🗺️ Map: deaths, kills, buildings, players, bases</sub></td>
    <td width="50%"><img src=".github/assets/screenshots/activity.jpg" alt="Activity feed"><br><sub>📜 Activity: every event, filterable</sub></td>
  </tr>
  <tr>
    <td><img src=".github/assets/screenshots/players.jpg" alt="Player ranking"><br><sub>🏆 Players: ranking and last seen</sub></td>
    <td><img src=".github/assets/screenshots/chat.jpg" alt="Chat with whispers and replies"><br><sub>💬 Chat: read and answer, whispers included</sub></td>
  </tr>
  <tr>
    <td><img src=".github/assets/screenshots/machine.jpg" alt="Machine health"><br><sub>🖥️ Machine: memory, CPU, disk, services</sub></td>
    <td><img src=".github/assets/screenshots/servers.jpg" alt="Server management"><br><sub>🔑 Servers: add a server, get its token</sub></td>
  </tr>
</table>

---

> [!WARNING]
> **The dashboard has no login of its own.** Anyone who can reach it can read your logs, post announcements and chat
> to your players, and create or delete server tokens. Always put it behind an authenticating proxy (Cloudflare Access,
> oauth2-proxy, Authelia, your reverse proxy's basic auth...) and never expose its port directly. See
> [🔒 Access](#-access) for the paths game servers must still reach.

## 🚀 Host your own

Any Rust Legacy server can send its data to its own dashboard, with no agent and no Linux: the game server makes the
requests itself.

**1. Run the container**

```sh
docker build -t rl-dashboard .
docker run -d --name rl-dashboard -p 127.0.0.1:3000:3000 -v rl-data:/data rl-dashboard
curl localhost:3000/api/health   # {"ok":true}
```

**2. Protect it** with an authenticating proxy (see [🔒 Access](#-access)), letting `/api/v2/ingest` and `/api/health`
through.

**3. Give it a domain name.** s&box refuses IP addresses and private networks. Locally, localhost is only accepted on
ports 80, 443, 8080 or 8443 (`next dev -p 8080` to test).

**4. Add your server.** On the **Servers** page, "Add a server": name and region. The token is shown once, with the two
lines to paste into the game server's config:

```
rl_dashboard_url https://my-dashboard.example.com
rl_dashboard_token rl_...
```

That's it: the server sends its events every 5 s and picks up the dashboard's announcements and messages in the reply.

<details>
<summary><b>How the game server talks to the dashboard</b></summary>

<br>

- If the dashboard is unreachable, the server keeps up to 5,000 lines and retries (5 s to 60 s).
- If its token is refused (401), it stops until `rl_dashboard_url` or `rl_dashboard_token` changes. "New token" on the
  Servers page revokes the old one at once.
- Player reports are the same in the game's admin menu and on the Feedback page (from the game version after 3.6.0): the
  server sends the state it holds (`reports_rev`) and gets its reports back only when they changed, with who closed them and
  their note. A report closed in game is marked read here, also from older games (read from their `[Admin]` line).
- Lines sent: game events (`[Activity]`, `[Bot]`, `[Stats]`...) and the game's server-side warnings and errors (world
  save, Hall of Fame, console commands), shown with a `Warning:` / `Error:` prefix on the Logs page. From the game version
  after 3.1.0, also `[Errors]`: every minute, the errors and uncaught exceptions of the server and the warnings of the
  game's code, counted by kind, with the first message of each. The Errors page groups them, kept 90 days.
- The server's name: from the game version after 3.1.4, `[Stats]` carries it (`+hostname`) and it replaces the one typed on
  the Servers page, which can then no longer be edited there.
- In the versions after 3.6.0, `[Stats]` also counts how often some features were used since the last line (`uses`: trades,
  vehicles, airdrops, sights, emotes, queue), as totals of the server without a player. The list of keys is closed
  ([`src/lib/feature-uses.ts`](src/lib/feature-uses.ts)), shown on the Usage page and kept 90 days.
- Telemetry: every 5 min, a dedicated server (by default, `rl_telemetry_enabled 0` to turn it off) or a lobby (only if its
  host accepted the usage statistics below) sends the **official** dashboard its name, version, players and slots, uptime,
  next wipe, whether it is a dedicated server or a lobby, its frame time (average, worst, hitches) and aggregated network
  figures (players' ping p50/p95/max, bandwidth in and out, connection quality). No SteamIDs, no player list, no events; the server or lobby
  name is sent as set (a lobby's default name holds its host's Steam name). The host prints one console line when it
  starts sending.
- Usage statistics (asked on the game's main menu, off until the player accepts, changed at any time in the options): the
  player's own game sends the **official** dashboard, through rustlegacy.io, which menus and functions are used, the
  kind and preset of the games joined and how long they last. A random id drawn at each launch, the game version and
  whether a server was ever joined on that PC; no SteamID, name, server name, typed text or position. The list of events
  is closed ([`src/lib/usage.ts`](src/lib/usage.ts)), anything else is refused. Neither the IP address nor the user agent
  is stored or logged, the date is kept to the hour, and everything is deleted after 90 days. Players who accepted the
  second version of the question also send the errors of their game: exception type, place in the code or game file, and
  count, never the message ([`src/lib/errors.ts`](src/lib/errors.ts)).

</details>

<details>
<summary><b>Docker image details</b></summary>

<br>

The image (Node 22, Debian slim) runs the standalone server as the non-root user `node`. `DATA_DIR=/data` is a volume:
keep it to keep the database. A host folder mounted on `/data` must be writable by uid 1000 (named volume, or
`chown 1000:1000`). No secret is baked into the image: secrets come from the environment at launch. The image checks
`/api/health` every 30 s (200 only if the database opens, 503 otherwise). Google Fonts must be reachable at build time.

</details>

## ⚙️ Configuration

Everything is optional except where noted. See [`.env.example`](.env.example); never commit real values.

| Variable | Purpose |
| -------- | ------- |
| `DATA_DIR` | folder of the SQLite database and its backups (`./data` in development, `/data` in the image) |
| `INGEST_TOKEN` | Bearer token of the [VPS agent](#-vps-agent-optional); not needed without it (each game server gets its own token on the Servers page) |
| `ALERT_WEBHOOK_URL` | private Discord webhook for [ops alerts](#-discord) |
| `ALERT_CHANNEL_ID` | instead of the webhook: a private channel where the bot of `DISCORD_BOT_TOKEN` posts the ops alerts |
| `DISCORD_BOT_TOKEN`, `DISCORD_STATUS_CHANNEL_ID`, `DISCORD_COUNTER_CHANNEL_ID` | public [player counter](#-discord) on Discord |
| `DISCORD_ALERTS_BOT_TOKEN`, `DISCORD_PUBLIC_KEY` | [raid alerts by DM](#-discord) |
| `REPORT_TOKEN`, `REPORT_WEBHOOK_URL`, `DASHBOARD_URL` | `DASHBOARD_URL` is the public address of this dashboard, for the links in the Discord alerts; the other two are for the official dashboard only: `REPORT_TOKEN` opens `POST /api/reports` (reports from the website, Bearer token; unset = refused; deleted after 12 months); `REPORT_WEBHOOK_URL` is a private staff Discord webhook told of each new report about a player (in game or from the site) |
| `HEALTH_TOKEN` | opens `GET /api/health/servers?hours=12` (Bearer token, read only: frames, players and memory of each server and machine, no names); unset = refused |
| `STAFF_LOG_CHANNEL_ID` | a private Discord channel where the bot of `DISCORD_BOT_TOKEN` posts every action of a moderator, and every ban from the whole game a staff member makes in game (with its proof, also shown on the Moderation page and the player's page, never in public); else read from `DATA_DIR/staff-log-channel.txt`; unset = nothing posted |
| `TELEMETRY_ENABLED` | `1` on the official dashboard only (Community page: official servers, dedicated servers and lobbies; Usage page: anonymous statistics of the players who agreed; Polls page: votes of the game's main menu, read from the site with `SITE_FEED_TOKEN`, [`src/lib/polls.ts`](src/lib/polls.ts)); otherwise `/api/telemetry` and `/api/usage` answer 404 and the pages do not exist |
| `SITE_FEED_URL`, `SITE_FEED_TOKEN` | official dashboard only: public snapshot (counts and curves, no names or SteamIDs) pushed to rustlegacy.io; with both, the ban form can also ban from the whole game (the ban is also ordered to every server, so a connected player is kicked within seconds), and a player one of its servers bans by itself (anti-cheat) is banned from it for good. Every 5 min, the reports about each player banned from the whole game are marked read, and a player banned by the anti-cheat is banned from the official Discord (`DISCORD_GUILD_ID`, else the guild of `DISCORD_STATUS_CHANNEL_ID`, `DISCORD_COUNTER_CHANNEL_ID`, `STAFF_LOG_CHANNEL_ID` or `ALERT_CHANNEL_ID`) through every account they linked from an official server, once (the bot of `DISCORD_BOT_TOKEN` needs Ban Members) |
| `ACCESS_TEAM`, `ACCESS_AUD`, `DASHBOARD_ADMINS` | [roles](#-access): your Access team domain (`x.cloudflareaccess.com`), the AUD tag of each Access application in front of the dashboard (comma-separated), the admins' e-mail addresses; all unset = everyone who reaches the dashboard is admin; only some of them set, or none while `SITE_FEED_TOKEN` is, = nobody gets in |
| `PORT`, `HOSTNAME` | listen address of the production server (3000; `0.0.0.0` in the image) |

## 🔒 Access

The app has no login: put an authenticating proxy in front of it. The official dashboard uses Cloudflare Zero Trust
(Access) through a Cloudflare tunnel, so its origin has no open port. If the origin's port is reachable from the
Internet without the proxy, the whole dashboard is public.

**Roles (optional, Cloudflare Access only).** With `ACCESS_TEAM` and `ACCESS_AUD` set, the dashboard checks the signed
`Cf-Access-Jwt-Assertion` token on every request (no token: 401). An address of `DASHBOARD_ADMINS` is admin; anyone else your Access
policies let in reads only: Live, Players, Activity, Chat, Feedback, Moderation and Bots, without whispers, channel lines (team, room, clan, plugins), positions or a ban's private evidence, and without any
button that sends or changes something (every write answers 403, `src/proxy.ts`). The official dashboard lets its Discord
moderators in that way. The three settings can also sit in `DATA_DIR/access.env` (`KEY=value` lines, read once at start;
the environment wins, key by key; a file that cannot be read makes nobody admin).

These paths must bypass the proxy's login (they check their own token, or none):

| Path | Who calls it | Auth |
| ---- | ------------ | ---- |
| `/api/v2/ingest` | game servers | the server's token from the Servers page |
| `/api/ingest`, `/api/agent/announcements` | the VPS agent | `INGEST_TOKEN` |
| `/api/discord/relay`, `/api/discord/interactions` | game servers, Discord | none / Discord signature (only with raid alerts) |
| `/api/discord/kofi` | Ko-fi | Ko-fi's verification token (`KOFI_TOKEN`) |
| `/api/telemetry` | game servers | none, open only with `TELEMETRY_ENABLED=1` |
| `/api/usage` | players who agreed to usage statistics, through rustlegacy.io | none, open only with `TELEMETRY_ENABLED=1` |
| `/api/health` | health checks | none |
| `/api/health/servers` | a scheduled check: frames, players and memory of each server, no player data | `HEALTH_TOKEN`; closed without it |

## 🧹 Players' data

Every night at 03:30 (Europe/Paris), the dashboard deletes what is older than:

| Data | Kept for |
| ---- | -------- |
| raw log lines | 14 days |
| anti-cheat warnings, and each player's daily combat figures | 12 months |
| the same combat figures, hour by hour | 30 days |
| player positions | 30 days |
| chat: public lines, team and plugin channels, whispers, what muted players tried to write, chat commands, an admin's message to one player, and the dashboard's own chat messages | 90 days |
| sessions, with their join and leave events | 12 months after they ended |
| reports from the website's form | 12 months |

Everything else about a player stays: names, total play time, kills, deaths, building, in-game reports, admin actions, the bans made from the dashboard (author, reason, evidence). The seven
nightly copies in `DATA_DIR/backups` still hold deleted data for about a week.

**Erase a player who asks for it**, by SteamID64. The first command only counts, table by table; the second one erases for good:

```sh
docker exec rl-dashboard node scripts/erase-player.ts 76561198000000001
docker exec rl-dashboard node scripts/erase-player.ts 76561198000000001 --yes
```

(In development: `DATA_DIR=./data node scripts/erase-player.ts ...`, Node 22.18 or later.) It also removes the other players' lines
that name this SteamID (their kills of this player, whispers to them, reports about them). It keeps a ban still running on a
server, with its admin line and its order, and a moderation order the server has not picked up yet. Their page is then gone: the ban
still shows on the Moderation page, and is lifted in the game's console (`removeid <SteamID64>`).

It cannot reach someone else's chat line that only says the name, the nightly copies, the game servers' own files (world save, Hall
of Fame) or the messages already posted on Discord. A player who joins again is recorded again.

## 🤖 Discord

<details>
<summary><b>🔔 Ops alerts</b> (<code>ALERT_WEBHOOK_URL</code> or <code>ALERT_CHANNEL_ID</code>)</summary>

<br>

The server checks the state every 60 s and posts cards in a private Discord channel:

- every game server, with or without the agent: nothing received for 10 min, or
  a median frame above 22 ms over 10 min (a healthy server holds 16.7 ms; clears at 18);
- every machine with the agent: disk above 90 %, less than 10 % of memory free, game service down or restarted;
- the main agent silent for more than 5 min.

Each card says what to look at and links to the pages of that server (logs, performance, errors) when `DASHBOARD_URL` is set.
Each incident is posted once, then a "✅" card with how long it lasted when it clears; a failed post is retried the next
minute. A dashboard that is down sends nothing: for the official one, [`watchdog.yml`](.github/workflows/watchdog.yml) checks from GitHub every 15 min
that its public snapshot on rustlegacy.io is fresh, and a failed run e-mails the workflow's author.

To create the webhook: private channel → Edit channel → Integrations → Webhooks → New webhook → Copy webhook URL. The URL
is a secret: never commit or log it.

</details>

<details>
<summary><b>🎮 Player counter</b> (<code>DISCORD_BOT_TOKEN</code>)</summary>

<br>

Every 60 s, the number of players in game (sbox.game counter, all servers):

- `DISCORD_STATUS_CHANNEL_ID`: one message, edited in place, with the counter, the 24 h peak, the players per server and
  the last 24 h curve (a PNG drawn by the server). The bot needs to view the channel, send messages, attach files, embed
  links and read history. After a restart it finds its message among the channel's last 20: keep the channel read-only
  for everyone else. On the official dashboard (`TELEMETRY_ENABLED=1`), a card above it lists the community servers (the
  public rustlegacy.io directory) and the number of lobbies and their players, never their names.
- `DISCORD_COUNTER_CHANNEL_ID`: a channel (a locked voice channel, say) renamed "🎮 12 in game". Discord allows 2
  renames per 10 min, so the name lags by 5 min at most. The bot needs "Manage Channels" on it.

</details>

<details>
<summary><b>🚨 Raid alerts by DM</b> (<code>DISCORD_ALERTS_BOT_TOKEN</code>, <code>DISCORD_PUBLIC_KEY</code>)</summary>

<br>

With the bot token (or `DISCORD_BOT_TOKEN`) and the public key of the same Discord application (developer portal →
General Information), the dashboard relays raid alerts from game servers (convar `rl_discord_alerts`, on by default):

1. In game, `/discord` gives an 8-character code valid for 10 min.
2. On Discord, `/link CODE` links the account to the SteamID, for that server only; the bot sends a test DM.
   `/unlink` stops the alerts on every server.
3. On each raid (explosive damage or a destroyed piece or door, at most once per 5 min per base), linked owners get a
   DM, at most one per 10 min per server.

The player's page shows the linked Discord account to moderators, even after `/unlink` (the bot says so when linking). Its
« Erase the Discord account » button removes it and the alerts: use it when the player asks. A link made from a community
server is marked as not proven: a modified server can ask for a code in any player's name.

The relay has no token: a server can only write to players who typed `/discord` on it. The bot must share a Discord
server with the player to DM them.

Setup: set the application's Interactions Endpoint URL to `https://<your-dashboard>/api/discord/interactions`, let
`/api/discord/relay` and `/api/discord/interactions` bypass your proxy, and invite the bot to your Discord (scope
`bot applications.commands`, no permissions). The dashboard registers `/link` and `/unlink` at each start.

</details>

<details>
<summary><b>☕ Ko-fi thank-you</b> (<code>KOFI_TOKEN</code>, <code>KOFI_CHANNEL_ID</code>, <code>KOFI_URL</code>)</summary>

<br>

Each Ko-fi payment, monthly ones included, is thanked once in the chat of every active server and in a Discord channel. The
donor's Discord name shows, or their public Ko-fi name when they have not linked Discord on Ko-fi; never the amount, message
or e-mail. A private donation, or one without a name, is thanked as "Someone".

Setup: on ko-fi.com/manage/webhooks, set the webhook URL to `https://<your-dashboard>/api/discord/kofi` and copy the
verification token (under Advanced) into `KOFI_TOKEN`. `KOFI_CHANNEL_ID` is the channel; the bot (`DISCORD_BOT_TOKEN`) needs
to view it and send messages. `KOFI_URL` is your Ko-fi page, added after the thank-you (empty = no link).

Never press Ko-fi's "Send test" button on live servers: it is thanked like a real donation, so every player sees it.
Use `tests/unit/kofi.test.ts` instead.

</details>

## 🐧 VPS agent (optional)

For Linux boxes that run game servers as systemd units `rl@1`, `rl@2`..., the Python agent in [`agent/`](agent)
(standard library, Python ≥ 3.10) adds the **Machine** page (memory, CPU, disk, services). It reads `journalctl` and sends
batches to `POST /api/ingest` with a machine sample every 15 s; it opens no port.

<details>
<summary><b>Install and run the agent</b></summary>

<br>

- **Install** (once, as root on the VPS): copy the contents of `agent/install.sh` into a file, run
  `sudo DASHBOARD_URL=https://... bash install.sh` and type the token when asked (no echo). Do not paste the script into
  an interactive root shell, and do not put the token on the command line (it would end up in `sudo`'s arguments and the
  shell history). To update: copy the new version into a file and run `sudo bash install.sh` again (the URL and token
  are kept). It creates the `rl-agent` user, `/opt/rl-agent/rl_agent.py`, `/etc/rl-agent.env` (0600) and
  `rl-agent.service`; it does not touch the game services. Logs: `journalctl -u rl-agent -n 20`.
- **Announcements**: it polls `GET /api/agent/announcements` every 5 s and writes each message as
  `server.announce "text"` into the server's console pipe `/run/rl/<n>.in` (a ban, mute or kick as `rl_ban`, `rl_mute`..., a role from 1.6.0 as `rl_role <SteamID> <admin|moderator|none>`); a message or a kick not picked up within 10 min expires,
  a ban, unban, mute or role within 24 h.
- **Variables**: `DASHBOARD_URL` (https required, except localhost or `RL_AGENT_ALLOW_HTTP=1`), `INGEST_TOKEN`,
  `RL_AGENT_STATE` (default `/var/lib/rl-agent/state.json`), `RL_AGENT_BACKFILL=1` (first start without state: read back
  the last 24 h).
- **Second machine** (servers on another VPS, which send their own logs with their token): install with
  `sudo DASHBOARD_URL=https://... RL_AGENT_HOST=na RL_AGENT_SERVERS=3,4 bash install.sh`. The agent then only sends a
  machine sample every 15 s, its local units `rl@1`, `rl@2` reported as servers 3 and 4 (a machine with `rl@1` alone: one id, `6`); the Machine page shows one block
  per machine, named after its servers' regions.
- **Failures**: network errors, HTTP 5xx, 429 and 401 are retried (1 s, 2 s, ... 60 s) without moving the cursor;
  400/413 split the batch in two to isolate a rejected line, which is then logged and dropped.
- `install.sh` is generated: after any change to `rl_agent.py` or `install.sh.in`, run `python3 agent/build_install.py`
  (a test checks that the embedded copy matches `rl_agent.py`).

</details>

## 🛠️ Development

Node 22.

```sh
npm install --ignore-scripts # better-sqlite3 ships prebuilt binaries; without the flag npm tries to compile it
cp .env.example .env.local
npm run seed-demo            # fake data in ./data, to see every screen
npm run dev                  # http://localhost:3000
```

| Command | What it does |
| ------- | ------------ |
| `npm test` | unit tests (Vitest) |
| `npx tsc --noEmit` | type check |
| `npm run e2e` | end-to-end tests (Playwright) on a production build, with throwaway data and secrets |
| `python3 -m unittest discover -s agent/tests` | agent tests |
| `npm run build` then `npm start` | production build (standalone) and server; `npm start` does not read `.env.local` |

<details>
<summary><b>End-to-end tests</b></summary>

<br>

`npm run e2e` builds the app and starts it on port 3100 (`E2E_PORT`), with a temporary data folder filled by the demo
mode (`tests/e2e/env.ts`, `tests/e2e/serve.ts`). `E2E_SKIP_BUILD=1` reuses the existing build. Playwright expects its own
Chromium (`npx playwright install chromium`); to use another one: `PW_CHROMIUM_PATH=/path/to/chrome npm run e2e` (add
`PW_NO_SANDBOX=1` when running as root).

</details>

## 🤝 Contributing

Issues and pull requests are welcome! Run `npm test`, `npx tsc --noEmit` and, for UI changes, `npm run e2e` before
opening a PR. The design system (colors, type, components) is described in [`design.md`](design.md). Questions and ideas:
come say hi on [Discord](https://discord.gg/4ASt3cURrD).

## 📄 License

[MIT](LICENSE). The map image `public/map/island.webp` is rendered from Rust Legacy game data and is not covered by the MIT
license.

<div align="center">
<sub>Made for the Rust Legacy community · <a href="https://rustlegacy.io">rustlegacy.io</a><br>Fan-made project, not affiliated with Facepunch Studios.</sub>
</div>
