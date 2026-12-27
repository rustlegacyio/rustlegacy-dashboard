/**
 * Who may do what. With Cloudflare Access settings (ACCESS_TEAM, ACCESS_AUD), the identity comes from the signed
 * `Cf-Access-Jwt-Assertion` token, never from a plain header: an address in DASHBOARD_ADMINS is « admin », any other signed-in
 * identity is « viewer » (moderators: read only, some pages). With none of those settings every request is admin; half of them, or
 * none on the dashboard that bans from the whole game (SITE_FEED_TOKEN), is a mistake and lets nobody in.
 */
export type Role = 'admin' | 'viewer';
export const ROLE_HEADER = 'x-dashboard-role';

/** Paths that check their own token (or none) and bypass Access: no role here, the route decides. */
const OPEN_API = ['/api/v2/ingest', '/api/ingest', '/api/agent/', '/api/discord/', '/api/telemetry', '/api/usage', '/api/reports', '/api/health'];
export const isOpenPath = (path: string) => OPEN_API.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));

/**
 * Pages a viewer may open (and their sub-pages); everything else answers 403. Logs (raw lines, whispers) stay admin only, and the
 * map (every base and player at once) too while a moderator may play on the servers they read.
 */
export const VIEWER_PAGES = ['/', '/players', '/activity', '/chat', '/feedback', '/moderation', '/bots'];
/** Read-only endpoints a viewer's pages call. */
const VIEWER_API = ['/api/live', '/api/sbox/live'];
/**
 * What a viewer never reads: private messages (whispers, to or from the staff) and channel lines (« [Team] … », « [Room] … », plugin
 * channels, « /c … » to a clan): moderators also play on the servers they moderate (RedFive, 20/12), so no enemy team's plans. The same for
 * one that a mute blocked (MUTED, MutedLine.cs in the game); what a muted player tried to say to everybody is theirs to read.
 */
export const viewerHides = (e: { kind: string; detail: string | null }) =>
  e.kind === 'WHISPER' || e.kind === 'REPLY' || ((e.kind === 'CHAT' || e.kind === 'MUTED') && /^\[.*\] /s.test(e.detail ?? ''))
  || (e.kind === 'MUTED' && (e.detail ?? '').startsWith('to='))
  || (e.kind === 'COMMAND' && /^\/c /i.test(e.detail ?? '')) || (e.kind === 'ADMIN' && (e.detail ?? '').includes('Message sent to '));
/** The game writes a public line that starts with « [ » as « \\[ », to tell it from a channel's: shown as it was typed. */
export const publicText = (detail: string) => detail.replace(/^\\\[/, '[');
/** The same for a blocked line, where « to= » (a whisper) is told apart too. */
export const mutedText = (detail: string) => detail.replace(/^\\(?=\[|to=)/, '');
/** The same as SQL over the events table. */
export const VIEWER_HIDDEN_SQL = "(kind IN ('WHISPER', 'REPLY') OR (kind IN ('CHAT', 'MUTED') AND COALESCE(detail, '') GLOB '[[]*] *')"
  + " OR (kind = 'MUTED' AND COALESCE(detail, '') LIKE 'to=%')"
  + " OR (kind = 'COMMAND' AND COALESCE(detail, '') LIKE '/c %') OR (kind = 'ADMIN' AND instr(COALESCE(detail, ''), 'Message sent to ') > 0))";
/**
 * A text of the game without its positions (« at 822,940 », « at 12 -340 5 », « to 1234.5,-987.25,12 », « 12 -340 5 m »): a viewer
 * never reads where a base or a player is. An amount (« gave 1,500 Wood ») stays.
 */
export const withoutPlaces = (text: string) => text
  .replace(/\b(at|to|of|exit) -?\d+(\.\d+)?((, ?-?\d+(\.\d+)?){1,2}| -?\d+(\.\d+)? -?\d+(\.\d+)?( m)?)(?![\d.]*\d)/g, '$1 …')
  .replace(/-?\d+ -?\d+ -?\d+ m\b/g, '…');
/** What people typed: a number there is theirs. Every other line is the game's, where a loot, a raid or a staff action says its place. */
const TYPED = ['CHAT', 'MUTED', 'COMMAND', 'FEEDBACK', 'ANNOUNCE'];
/** What a viewer reads of these events. */
export const forViewer = <E extends { kind: string; detail: string | null }>(events: E[]): E[] =>
  events.filter((e) => !viewerHides(e)).map((e) => ({
    ...e, ...('x' in e ? { x: null, y: null, z: null } : {}), detail: e.detail && !TYPED.includes(e.kind) ? withoutPlaces(e.detail) : e.detail,
  }));

export function viewerMay(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (path.startsWith('/api/')) return VIEWER_API.includes(path);
  return VIEWER_PAGES.some((p) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`)));
}

export type AccessEnv = { ACCESS_TEAM?: string; ACCESS_AUD?: string; DASHBOARD_ADMINS?: string; SITE_FEED_TOKEN?: string };
type Jwk = JsonWebKey & { kid: string };

const list = (s: string | undefined) => (s ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const bytes = (b64url: string) => Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (b64url: string) => JSON.parse(new TextDecoder().decode(bytes(b64url)));

let certs: { team: string; at: number; keys: Jwk[] } | null = null;
async function keys(team: string, now: number, kid: string): Promise<Jwk[]> {
  // Access rotates its keys every few weeks: refetch hourly, or at once for an unknown kid
  if (!certs || certs.team !== team || now - certs.at > 3_600_000 || !certs.keys.some((k) => k.kid === kid)) {
    const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
    certs = { team, at: now, keys: ((await r.json()) as { keys: Jwk[] }).keys };
  }
  return certs.keys;
}

/** The role of this request, or null when it carries no valid Access token (fails closed). ACCESS_AUD may list several apps. */
export async function roleOf(token: string | null, env: AccessEnv, now = Date.now()): Promise<Role | null> {
  const team = env.ACCESS_TEAM?.trim();
  const auds = list(env.ACCESS_AUD);
  if (!team && !auds.length) return list(env.DASHBOARD_ADMINS).length || env.SITE_FEED_TOKEN?.trim() ? null : 'admin';
  if (!team || !auds.length || !token) return null;
  try {
    const [head, body, sig] = token.split('.');
    const { alg, kid } = json(head);
    if (alg !== 'RS256') return null;
    const jwk = (await keys(team, now, kid)).find((k) => k.kid === kid);
    if (!jwk) return null;
    const algo = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', jwk, algo, false, ['verify']);
    if (!(await crypto.subtle.verify(algo, key, bytes(sig), new TextEncoder().encode(`${head}.${body}`)))) return null;
    const c = json(body);
    if (!([c.aud].flat() as string[]).some((a) => auds.includes(String(a).toLowerCase())) || c.iss !== `https://${team}` || !(c.exp * 1000 > now)) return null;
    // a moderator signs in through Discord with a made-up address (discord.invalid), never one of the admins'
    return typeof c.email === 'string' && list(env.DASHBOARD_ADMINS).includes(c.email.toLowerCase()) ? 'admin' : 'viewer';
  } catch {
    return null;
  }
}
