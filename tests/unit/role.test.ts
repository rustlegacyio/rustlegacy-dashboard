import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSettings } from '../../src/lib/auth/access-env';
import { isOpenPath, roleOf, viewerHides, viewerMay } from '../../src/lib/auth/role';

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
    for (const p of ['/map', '/machine', '/servers', '/logs', '/errors', '/stats', '/community', '/usage', '/playersx', '/api/servers']) expect(viewerMay('GET', p), p).toBe(false);
  });
  it('open paths are exactly the ones that check their own token', () => {
    for (const p of ['/api/v2/ingest', '/api/ingest', '/api/agent/announcements', '/api/discord/kofi', '/api/telemetry', '/api/usage', '/api/reports', '/api/health']) expect(isOpenPath(p), p).toBe(true);
    for (const p of ['/api/moderation', '/api/servers', '/api/ingestx', '/api/chat', '/']) expect(isOpenPath(p), p).toBe(false);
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
    expect(viewerHides({ kind: 'CHAT', detail: 'hello [Team]' })).toBe(false);
    expect(viewerHides({ kind: 'KILL', detail: null })).toBe(false);
  });
});
