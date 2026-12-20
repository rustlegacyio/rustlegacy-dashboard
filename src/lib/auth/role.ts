import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Who may do what. With Cloudflare Access settings (ACCESS_TEAM, ACCESS_AUD), the identity comes from the signed
 * `Cf-Access-Jwt-Assertion` token, never from a plain header: an address in DASHBOARD_ADMINS is « admin », any other signed-in
 * identity is « viewer » (moderators: read only, some pages). Without those settings every request is admin, as before.
 */
export type Role = 'admin' | 'viewer';
export const ROLE_HEADER = 'x-dashboard-role';

/** Paths that check their own token (or none) and bypass Access: no role here, the route decides. */
const OPEN_API = ['/api/v2/ingest', '/api/ingest', '/api/agent/', '/api/discord/', '/api/telemetry', '/api/usage', '/api/reports', '/api/health'];
export const isOpenPath = (path: string) => OPEN_API.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));

/** Pages a viewer may open (and their sub-pages); everything else answers 403. Logs (raw lines, whispers) stay admin only. */
export const VIEWER_PAGES = ['/', '/players', '/activity', '/chat', '/feedback', '/moderation', '/bots', '/map'];
/** Read-only endpoints a viewer's pages call. */
const VIEWER_API = ['/api/live', '/api/sbox/live'];
/** Kinds a viewer never sees: private messages between players (and to or from the staff). */
export const VIEWER_HIDDEN_KINDS = ['WHISPER', 'REPLY'];

export function viewerMay(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (path.startsWith('/api/')) return VIEWER_API.includes(path);
  return VIEWER_PAGES.some((p) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`)));
}

export type AccessEnv = { ACCESS_TEAM?: string; ACCESS_AUD?: string; DASHBOARD_ADMINS?: string };
const ACCESS_KEYS = ['ACCESS_TEAM', 'ACCESS_AUD', 'DASHBOARD_ADMINS'] as const;

/** `KEY=value` lines; anything else is ignored. */
export function parseSettings(text: string): AccessEnv {
  const out: AccessEnv = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf('=');
    const key = line.slice(0, at).trim() as (typeof ACCESS_KEYS)[number];
    if (at > 0 && ACCESS_KEYS.includes(key)) out[key] = line.slice(at + 1).trim();
  }
  return out;
}

let fileEnv: AccessEnv | null = null;
/** The environment, or else DATA_DIR/access.env (read once: restart after changing it), like anticheat-rules.txt. */
export function accessEnv(): AccessEnv {
  if (ACCESS_KEYS.some((k) => process.env[k])) return Object.fromEntries(ACCESS_KEYS.map((k) => [k, process.env[k]]));
  if (!fileEnv) {
    try {
      fileEnv = parseSettings(readFileSync(join(process.env.DATA_DIR ?? '', 'access.env'), 'utf8'));
    } catch {
      fileEnv = {};
    }
  }
  return fileEnv;
}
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
  if (!team && !auds.length) return 'admin';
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
