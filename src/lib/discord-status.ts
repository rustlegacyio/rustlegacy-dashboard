import { createElement as h, type ReactElement } from 'react';
import { ImageResponse } from 'next/og';
import { z } from 'zod';
import { getDb } from './db/instance';
import { getOnline } from './queries/online';
import { breakGaps } from './sbox-chart';
import { getSboxHistory, SAMPLE_MS, type SboxPoint } from './sbox-history';
import { fetchUsage, SBOX_PAGE } from './sbox';
import { listServers } from './servers';
import { type CommunityServer, listCommunity } from './telemetry';

/** Public player counter on Discord: one message edited in place (count + 24 h chart) and a channel renamed to the count. */
export const STATUS_INTERVAL_MS = 60_000;
/** Discord allows 2 renames per 10 min and per channel. */
export const RENAME_INTERVAL_MS = 5 * 60_000;
const DAY = 24 * 3_600_000;
const API = 'https://discord.com/api/v10';
const FLAG = '__rlDiscordStatusStarted';
const FILE = 'players.png';

const W = 800;
const H = 300;
const PLOT = { x: 52, y: 56, w: 728, h: 196 };
// Same values as globals.css (--panel, --line, --text, --muted, --accent).
const C = { bg: '#38383d', line: '#4a4a50', text: '#e9e6df', muted: '#a4a19a', accent: '#d6452b' };

/** "in game", not "online": in a Discord server "online" reads as members connected to Discord. */
export const channelName = (players: number) => `🎮 ${players} in game`;

/** Top of the y axis: an even number above the peak, never under 4 so an empty day is not a flat line at the top. */
export const axisMax = (peak: number) => Math.max(4, Math.ceil((peak * 1.15) / 2) * 2);

/** SVG paths of the line and of the area under it; a missing reading (dashboard off) cuts both. */
export function chartPaths(points: SboxPoint[], fromMs: number, toMs: number, max: number): { line: string; area: string } {
  const x = (ts: number) => (PLOT.x + ((ts - fromMs) / (toMs - fromMs)) * PLOT.w).toFixed(1);
  const y = (n: number) => (PLOT.y + PLOT.h - (Math.min(n, max) / max) * PLOT.h).toFixed(1);
  const base = PLOT.y + PLOT.h;
  let line = '';
  let area = '';
  let first: string | null = null;
  let last = '';
  const close = () => { if (first !== null) area += `L${last},${base}L${first},${base}Z`; first = null; };
  for (const p of breakGaps(points, 3 * SAMPLE_MS)) {
    if (p.now === null) { close(); continue; }
    const px = x(p.ts);
    const cmd = `${first === null ? 'M' : 'L'}${px},${y(p.now)}`;
    line += cmd;
    area += cmd;
    first ??= px;
    last = px;
  }
  close();
  return { line, area };
}

const label = (text: string, style: Record<string, unknown>) =>
  h('div', { key: `${text}${style.left}${style.top}`, style: { position: 'absolute', display: 'flex', fontSize: 15, color: C.muted, ...style } }, text);

export function chartElement(points: SboxPoint[], nowMs: number): ReactElement {
  const from = nowMs - DAY;
  const max = axisMax(Math.max(0, ...points.map((p) => p.now)));
  const { line, area } = chartPaths(points, from, nowMs, max);
  const rows = [0, max / 2, max].map((n) => ({ n, y: PLOT.y + PLOT.h - (n / max) * PLOT.h }));
  // One tick every 6 h on round UTC hours: the image is the same for every reader, so no local time.
  const ticks: { x: number; text: string }[] = [];
  for (let t = Math.ceil(from / (DAY / 4)) * (DAY / 4); t <= nowMs; t += DAY / 4) {
    ticks.push({ x: PLOT.x + ((t - from) / DAY) * PLOT.w, text: `${String(new Date(t).getUTCHours()).padStart(2, '0')}:00` });
  }
  return h('div', { style: { width: W, height: H, display: 'flex', position: 'relative', background: C.bg } },
    label('PLAYERS IN GAME · LAST 24 H', { left: 20, top: 18, color: C.text, fontSize: 17, letterSpacing: 1 }),
    label('UTC', { right: 20, top: 20 }),
    h('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, style: { position: 'absolute', left: 0, top: 0 } },
      ...rows.map((r) => h('line', { key: r.n, x1: PLOT.x, x2: PLOT.x + PLOT.w, y1: r.y, y2: r.y, stroke: C.line, strokeWidth: 1 })),
      h('path', { d: area, fill: C.accent, fillOpacity: 0.22 }),
      h('path', { d: line, fill: 'none', stroke: C.accent, strokeWidth: 3, strokeLinejoin: 'round', strokeLinecap: 'round' }),
    ),
    ...rows.map((r) => label(String(r.n), { left: 0, top: r.y - 10, width: PLOT.x - 10, justifyContent: 'flex-end' })),
    ...ticks.map((t) => label(t.text, { left: t.x - 30, top: PLOT.y + PLOT.h + 10, width: 60, justifyContent: 'center' })),
  );
}

export const chartPng = (points: SboxPoint[], nowMs: number): Promise<ArrayBuffer> =>
  new ImageResponse(chartElement(points, nowMs), { width: W, height: H }).arrayBuffer();

/** Names come from game servers: one line, no markdown, link or mention. */
export const plain = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[\\*_~`|<>@:#[\]()]/g, '\\$&');

export type ServerCount = { name: string; players: number };

const DIRECTORY = 'https://rustlegacy.io/api/servers';
const MAX_LISTED = 15;
const directorySchema = z.object({
  servers: z.array(z.object({ name: z.string(), players: z.number(), max_players: z.number(), official: z.boolean() })),
});
export type DirectoryServer = z.infer<typeof directorySchema>['servers'][number];

/** Dedicated servers as Steam lists them: the telemetry is not verified, anyone could put a name on our Discord through it. */
async function fetchDirectory(): Promise<DirectoryServer[]> {
  const r = await fetch(DIRECTORY, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return directorySchema.parse(await r.json()).servers;
}

/** Card above the counter: community servers by name (left out while `directory` was never read), lobbies as a total only, since private
 * ones send telemetry too and their default name holds the host's Steam name. `inGame` bounds the totals, which can be forged. */
export function communityEmbed(directory: DirectoryServer[] | null, telemetry: CommunityServer[], inGame: number) {
  const servers = directory?.filter((s) => !s.official).sort((a, b) => b.players - a.players).slice(0, MAX_LISTED)
    .map((s) => `**${plain(s.name.slice(0, 64)) || 'Unnamed server'}** · ${s.players}/${s.max_players}`);
  const lobbies = telemetry.filter((s) => s.online && s.official === null && s.kind === 'lobby');
  const count = Math.min(lobbies.length, inGame);
  const players = Math.min(lobbies.reduce((n, s) => n + s.players, 0), inGame);
  return {
    title: 'Community servers & lobbies',
    url: 'https://rustlegacy.io/servers',
    color: 0xd6452b,
    description: [
      ...(servers ? [servers.join('\n') || 'No community server online', ''] : []),
      `**Lobbies** · ${count} online, ${players} ${players === 1 ? 'player' : 'players'}`,
    ].join('\n'),
  };
}

export function statusPayload(players: number, peak24h: number, servers: ServerCount[], nowMs: number) {
  return {
    embeds: [{
      title: 'Rust Legacy',
      url: `${SBOX_PAGE}/metrics/insights`,
      color: 0xd6452b,
      description: `🎮 **${players}** ${players === 1 ? 'player' : 'players'} in game right now\n-# Official & community servers and lobbies`,
      fields: [
        { name: '24 h peak', value: String(peak24h), inline: true },
        ...(servers.length ? [{ name: 'Official servers', value: servers.map((s) => `**${s.name}** · ${s.players}`).join('\n').slice(0, 1024) }] : []),
      ],
      image: { url: `attachment://${FILE}` },
      footer: { text: 'Updated' },
      timestamp: new Date(nowMs).toISOString(),
    }],
    attachments: [{ id: 0, filename: FILE }],
  };
}

type Config = { token: string; messageChannel?: string; counterChannel?: string };
type State = { messageId: string | null; name: string | null; renamedAt: number; directory: DirectoryServer[] | null };

export async function call(token: string, method: string, path: string, body?: FormData | object, auditReason?: string): Promise<Response> {
  const form = body instanceof FormData;
  return fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bot ${token}`,
      'user-agent': 'DiscordBot (https://sbox.game, 1.0)',
      ...(body && !form ? { 'content-type': 'application/json' } : {}),
      ...(auditReason ? { 'x-audit-log-reason': encodeURIComponent(auditReason.slice(0, 400)) } : {}),
    },
    body: form ? body : body && JSON.stringify(body),
  });
}

/** One pass. Stateless across restarts: the message to edit is found again as the bot's last one in the channel. */
export async function runStatusUpdate(cfg: Config, state: State, nowMs: number): Promise<void> {
  const usage = await fetchUsage();
  if (!usage) return; // sbox.game unreachable: keep the last number rather than show 0
  const history = getSboxHistory(getDb(), nowMs);
  const points = [...history.day, { ts: nowMs, now: usage.now }];
  // Every server feeding this dashboard is an official one (community servers only send telemetry).
  const online = getOnline(getDb(), nowMs);
  const servers = listServers(getDb()).filter((s) => s.archivedAt === null)
    .map((s) => ({ name: s.name, players: online.filter((p) => p.server === s.id).length }));

  if (cfg.messageChannel) {
    const base = `/channels/${cfg.messageChannel}/messages`;
    if (!state.messageId) {
      // The first part of a bot token is its user id in base64.
      const botId = Buffer.from(cfg.token.split('.')[0], 'base64').toString();
      const r = await call(cfg.token, 'GET', `${base}?limit=20`);
      if (!r.ok) throw new Error(`lecture du salon : HTTP ${r.status}`);
      const mine = (await r.json() as { id: string; author: { id: string } }[]).find((m) => m.author.id === botId);
      state.messageId = mine?.id ?? null;
    }
    const payload = statusPayload(usage.now, Math.max(history.peak24h ?? 0, usage.now), servers, nowMs);
    const embeds: object[] = payload.embeds;
    if (process.env.TELEMETRY_ENABLED === '1') { // official dashboard only
      try { state.directory = await fetchDirectory(); } // site down: the last list stays
      catch (e) { console.error('discord : annuaire illisible', e instanceof Error ? e.message : e); }
      // first: Discord opens a channel at the bottom, a long list must not push the counter out of view
      embeds.unshift(communityEmbed(state.directory, listCommunity(getDb(), nowMs), usage.now));
    }
    const form = new FormData();
    form.set('payload_json', JSON.stringify(payload));
    form.set('files[0]', new Blob([await chartPng(points, nowMs)], { type: 'image/png' }), FILE);
    const r = state.messageId
      ? await call(cfg.token, 'PATCH', `${base}/${state.messageId}`, form)
      : await call(cfg.token, 'POST', base, form);
    if (r.status === 404) state.messageId = null; // message deleted by hand: posted again at the next pass
    else if (!r.ok) throw new Error(`message : HTTP ${r.status}`);
    else state.messageId ??= (await r.json() as { id: string }).id;
  }

  const name = channelName(usage.now);
  if (cfg.counterChannel && name !== state.name && nowMs - state.renamedAt >= RENAME_INTERVAL_MS) {
    const r = await call(cfg.token, 'PATCH', `/channels/${cfg.counterChannel}`, { name });
    if (!r.ok) throw new Error(`renommage : HTTP ${r.status}`);
    state.name = name;
    state.renamedAt = nowMs;
  }
}

/** Production wiring (instrumentation.ts). Does nothing without DISCORD_BOT_TOKEN and at least one channel id. */
export function startDiscordStatus(): boolean {
  const token = process.env.DISCORD_BOT_TOKEN;
  const cfg = { token: token ?? '', messageChannel: process.env.DISCORD_STATUS_CHANNEL_ID, counterChannel: process.env.DISCORD_COUNTER_CHANNEL_ID };
  const g = globalThis as unknown as Record<string, unknown>;
  if (!token || (!cfg.messageChannel && !cfg.counterChannel) || g[FLAG]) return false;
  g[FLAG] = true;
  const state: State = { messageId: null, name: null, renamedAt: 0, directory: null };
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runStatusUpdate(cfg, state, Date.now())
      .catch((e) => console.error('discord : échec', e instanceof Error ? e.message : e)) // token never logged
      .finally(() => { running = false; });
  };
  setTimeout(tick, 15_000).unref();
  setInterval(tick, STATUS_INTERVAL_MS).unref();
  return true;
}
