import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessEnv, parseSettings } from '../../src/lib/auth/access-env';
import { forViewer, isOpenPath, mutedText, roleOf, viewerHides, viewerMay, withoutPlaces } from '../../src/lib/auth/role';

const TEAM = 'team.cloudflareaccess.com';
const env = { ACCESS_TEAM: TEAM, ACCESS_AUD: 'old-app, new-app', DASHBOARD_ADMINS: 'boss@example.com' };
const b64 = (x: Uint8Array | string) => Buffer.from(x).toString('base64url');

async function signer() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }))));
  return async (claims: object, kid = 'k1') => {
    const data = `${b64(JSON.stringify({ alg: 'RS256', kid }))}.${b64(JSON.stringify(claims))}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(data));
    return `${data}.${b64(new Uint8Array(sig))}`;
  };
}
const NOW = 1_800_000_000_000;
const claims = (o: object = {}) => ({ aud: ['new-app'], iss: `https://${TEAM}`, exp: NOW / 1000 + 60, email: 'mod@discord.invalid', ...o });

afterEach(() => vi.unstubAllGlobals());

describe('roleOf', () => {
  it('without Access settings everyone is admin (self-hosted dashboards keep working)', async () => {
    expect(await roleOf(null, {})).toBe('admin');
  });
  it('fails closed when half configured or without a token', async () => {
    expect(await roleOf('x', { ACCESS_TEAM: TEAM })).toBeNull();
    expect(await roleOf(null, env)).toBeNull();
    expect(await roleOf('not.a.jwt', env)).toBeNull();
  });
  it('admin only for an address of DASHBOARD_ADMINS, any other signed identity reads', async () => {
    const sign = await signer();
    expect(await roleOf(await sign(claims({ email: 'Boss@Example.com' })), env, NOW)).toBe('admin');
    expect(await roleOf(await sign(claims()), env, NOW)).toBe('viewer');
    expect(await roleOf(await sign(claims({ email: undefined })), env, NOW)).toBe('viewer');
  });
  it('refuses a wrong audience, issuer, an expired token or a forged signature', async () => {
    const sign = await signer();
    expect(await roleOf(await sign(claims({ aud: ['other'] })), env, NOW)).toBeNull();
    expect(await roleOf(await sign(claims({ iss: 'https://evil.cloudflareaccess.com' })), env, NOW)).toBeNull();
    expect(await roleOf(await sign(claims({ exp: NOW / 1000 - 1 })), env, NOW)).toBeNull();
    const [h, , s] = (await sign(claims())).split('.');
    expect(await roleOf(`${h}.${b64(JSON.stringify(claims({ email: 'boss@example.com' })))}.${s}`, env, NOW)).toBeNull();
  });
});

/** Every API route and the methods it exports, from the files themselves: a new write route is closed to viewers by default. */
function routes(): { path: string; methods: string[] }[] {
  const root = join(__dirname, '../../src/app/api');
  const out: { path: string; methods: string[] }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'route.ts') {
        const methods = [...readFileSync(p, 'utf8').matchAll(/export (?:async )?function (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
        out.push({ path: `/api/${relative(root, dir).split(sep).join('/')}`, methods });
      }
    }
  };
  walk(root);
  return out;
}

describe('viewerMay', () => {
  it('no write anywhere for a viewer', () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(10);
    for (const r of all) for (const m of r.methods.filter((x) => x !== 'GET')) expect(viewerMay(m, r.path), `${m} ${r.path}`).toBe(false);
    expect(viewerMay('POST', '/players')).toBe(false);
  });
  it('reads the moderation pages, not the map, machine, servers, logs or errors', () => {
    for (const p of ['/', '/players', '/players/76561198000000001', '/activity', '/chat', '/feedback', '/moderation', '/bots']) expect(viewerMay('GET', p), p).toBe(true);
    for (const p of ['/map', '/machine', '/servers', '/logs', '/errors', '/stats', '/journey', '/community', '/usage', '/polls', '/polls/csv', '/playersx', '/api/servers']) expect(viewerMay('GET', p), p).toBe(false);
  });
  it('open paths are exactly the ones that check their own token', () => {
    for (const p of ['/api/v2/ingest', '/api/ingest', '/api/agent/announcements', '/api/discord/kofi', '/api/telemetry', '/api/usage', '/api/reports', '/api/health']) expect(isOpenPath(p), p).toBe(true);
    for (const p of ['/api/moderation', '/api/servers', '/api/ingestx', '/api/chat', '/']) expect(isOpenPath(p), p).toBe(false);
  });
});

describe('settings gone missing', () => {
  it('nobody is admin by accident: half the settings, or none on the official dashboard', async () => {
    expect(await roleOf(null, {})).toBe('admin'); // a self-hosted dashboard without Access
    expect(await roleOf(null, { DASHBOARD_ADMINS: 'a@b.c' })).toBeNull();
    expect(await roleOf(null, { SITE_FEED_TOKEN: 'x' })).toBeNull();
    expect(await roleOf(null, { ACCESS_TEAM: 't' })).toBeNull();
  });
  it('one key in the environment does not drop the others of the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-role-'));
    writeFileSync(join(dir, 'access.env'), 'ACCESS_TEAM=t\nACCESS_AUD=a\nDASHBOARD_ADMINS=old@b.c');
    vi.stubEnv('DATA_DIR', join(dir, 'missing'));
    vi.stubEnv('DASHBOARD_ADMINS', 'new@b.c');
    expect(accessEnv()).toEqual({ DASHBOARD_ADMINS: 'new@b.c' });
    mkdirSync(join(dir, 'broken', 'access.env'), { recursive: true }); // there, but unreadable
    vi.stubEnv('DATA_DIR', join(dir, 'broken'));
    vi.stubEnv('DASHBOARD_ADMINS', '');
    expect(accessEnv().DASHBOARD_ADMINS).toBe('?'); // roleOf lets nobody in
    vi.stubEnv('DASHBOARD_ADMINS', 'new@b.c');
    vi.stubEnv('DATA_DIR', dir); // the failed read was not kept
    expect(accessEnv()).toEqual({ ACCESS_TEAM: 't', ACCESS_AUD: 'a', DASHBOARD_ADMINS: 'new@b.c' });
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('parseSettings (DATA_DIR/access.env)', () => {
  it('reads the three keys, trims, ignores the rest', () => {
    expect(parseSettings('ACCESS_TEAM= t.cloudflareaccess.com \r\n# note\nACCESS_AUD=a,b\nOTHER=x\nDASHBOARD_ADMINS=a@b.c')).toEqual({
      ACCESS_TEAM: 't.cloudflareaccess.com', ACCESS_AUD: 'a,b', DASHBOARD_ADMINS: 'a@b.c',
    });
  });
});

describe('viewerHides', () => {
  it('whispers and channel lines, not public chat', () => {
    expect(viewerHides({ kind: 'WHISPER', detail: 'to=x :: y' })).toBe(true);
    expect(viewerHides({ kind: 'CHAT', detail: '[Team] raid at f10' })).toBe(true);
    expect(viewerHides({ kind: 'CHAT', detail: '[My Plugin] hi' })).toBe(true);
    expect(viewerHides({ kind: 'CHAT', detail: '[Clan [ABC]] raid at nine' })).toBe(true);
    expect(viewerHides({ kind: 'CHAT', detail: 'hello [Team]' })).toBe(false);
    expect(viewerHides({ kind: 'KILL', detail: null })).toBe(false);
  });
  it('what a mute blocked: the same rule, on the shape of the line', () => {
    expect(viewerHides({ kind: 'MUTED', detail: 'why am I muted' })).toBe(false);
    expect(viewerHides({ kind: 'MUTED', detail: '(sign) shop closed' })).toBe(false);
    expect(viewerHides({ kind: 'MUTED', detail: '\\[x] hello' })).toBe(false);
    expect(viewerHides({ kind: 'MUTED', detail: '\\to=nobody' })).toBe(false);
    expect(viewerHides({ kind: 'MUTED', detail: '[Team] raid at f10' })).toBe(true);
    expect(viewerHides({ kind: 'MUTED', detail: 'to=Bob (bot) :: hi' })).toBe(true);
    expect(mutedText('\\to=nobody')).toBe('to=nobody');
    expect(mutedText('\\o/')).toBe('\\o/');
  });
  it('a clan line typed as a command, and a private message of the staff', () => {
    expect(viewerHides({ kind: 'COMMAND', detail: '/c raid tonight' })).toBe(true);
    expect(viewerHides({ kind: 'COMMAND', detail: '/clan create x' })).toBe(false);
    expect(viewerHides({ kind: 'ADMIN', detail: 'Mo: Message sent to Bob: hi' })).toBe(true);
  });
  it('no position in what a viewer reads', () => {
    expect(withoutPlaces('went through Wood Wall (own) at 822,-940')).toBe('went through Wood Wall (own) at …');
    expect(withoutPlaces('Teleported Bob to 1234.5678,-987.25,12')).toBe('Teleported Bob to …');
    expect(withoutPlaces('On its way to Hangar, 12 -340 5 m.')).toBe('On its way to Hangar, ….');
    expect(withoutPlaces('Jeep, seat 0, 42 km/h, exit 822.1 -940.5 12.3, ejected')).toBe('Jeep, seat 0, 42 km/h, exit …, ejected');
    expect(withoutPlaces('gave 1,500 Wood to Bob')).toBe('gave 1,500 Wood to Bob');
    const [loot] = forViewer([{ kind: 'LOOT', x: 1, y: 2, z: 3, detail: 'Large Wood Storage of 76561190000000001 at 812 -340 5, access=none: C4 x2' }]);
    expect(loot).toEqual({ kind: 'LOOT', x: null, y: null, z: null, detail: 'Large Wood Storage of 76561190000000001 at …, access=none: C4 x2' });
    const [a, c] = forViewer([{ kind: 'ADMIN', detail: 'removed the base of 7 at 12 -340 5 m (31 pieces)' }, { kind: 'CHAT', detail: 'come to 1,2' }]);
    expect(a.detail).toBe('removed the base of 7 at … (31 pieces)');
    expect(c.detail).toBe('come to 1,2');
    const [trade] = forViewer([{ kind: 'TRADE', x: 1, y: 2, z: 3, detail: 'gave 250 Wood to Bob (76561190000000001), got C4 x2' }]);
    expect(trade).toEqual({ kind: 'TRADE', x: null, y: null, z: null, detail: 'gave 250 Wood to Bob (76561190000000001), got C4 x2' });
  });
});
