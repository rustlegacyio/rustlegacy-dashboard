import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDb } from '@/lib/db/instance';
import { DM_GAP_MS, CODE_TTL_MS, issueCode, raidRecipients, redeemCode, verifyDiscord, MAX_LIVE_CODES } from '@/lib/discord-alerts';
import { POST as erase } from '@/app/api/players/erase-discord/route';
import { POST as relay } from '@/app/api/discord/relay/route';
import { POST as interactions } from '@/app/api/discord/interactions/route';

const T = 1_700_000_000_000;
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const BOB = '76561198000000002';
const ANN = '76561198000000003';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(12).toString('hex');
let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-discord-'));
  process.env.DATA_DIR = dir;
  process.env.DISCORD_BOT_TOKEN = 'MTIz.x.y';
  process.env.DISCORD_PUBLIC_KEY = PUB;
  // Discord REST: DM channel, then message.
  fetchMock = vi.fn(async (url: string) => Response.json(String(url).endsWith('/users/@me/channels') ? { id: 'dm1' } : { id: 'm1' }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.DISCORD_BOT_TOKEN;
  delete process.env.DISCORD_PUBLIC_KEY;
});

const signed = (body: object, key = privateKey) => {
  const raw = JSON.stringify(body);
  const ts = '1700000000';
  const sig = sign(null, Buffer.from(ts + raw), key).toString('hex');
  return new Request('http://localhost/api/discord/interactions', {
    method: 'POST', body: raw, headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts },
  });
};
const relayed = (b: object) => relay(new Request('http://localhost/api/discord/relay', { method: 'POST', body: JSON.stringify(b) }));

describe('discord alerts', () => {
  it('verifies Discord signatures and refuses a wrong key or a changed body', () => {
    const raw = '{"type":1}';
    const sig = sign(null, Buffer.from('1' + raw), privateKey).toString('hex');
    expect(verifyDiscord(PUB, sig, '1', raw)).toBe(true);
    expect(verifyDiscord(PUB, sig, '1', '{"type":2}')).toBe(false);
    const other = generateKeyPairSync('ed25519').privateKey;
    expect(verifyDiscord(PUB, sign(null, Buffer.from('1' + raw), other).toString('hex'), '1', raw)).toBe(false);
    expect(verifyDiscord(PUB, null, '1', raw)).toBe(false);
  });

  it('a code is single use, expires, and a new one replaces the old', () => {
    const db = getDb();
    const old = issueCode(db, A, 'EU #1', BOB, T)!;
    const code = issueCode(db, A, 'EU #1', BOB, T)!;
    expect(redeemCode(db, old, 'd1', T)).toBeNull();
    expect(redeemCode(db, code.toLowerCase(), 'd1', T)).toEqual({ server: 'EU #1' });
    expect(redeemCode(db, code, 'd2', T)).toBeNull();
    expect(redeemCode(db, issueCode(db, A, 'EU #1', ANN, T)!, 'd1', T + CODE_TTL_MS + 1)).toBeNull();
  });

  it('made-up servers filling the pending codes do not take them from an official server', () => {
    const db = getDb();
    db.prepare("INSERT INTO servers (id, name, install_id) VALUES (901, 'EU #1', ?)").run(A);
    db.transaction(() => {
      const add = db.prepare("INSERT INTO discord_codes (code, install_id, steam_id, server_name, expires_at) VALUES (?, ?, ?, 'x', ?)");
      for (let i = 0; i < MAX_LIVE_CODES; i++) add.run(`X${i}`, i.toString(16).padStart(32, '0'), BOB, T + CODE_TTL_MS);
    })();
    expect(issueCode(db, B, 'Other', BOB, T)).toBeNull();
    expect(issueCode(db, A, 'EU #1', BOB, T)).toMatch(/^[A-Z2-9]{8}$/);
  });

  it('a raid reaches only owners linked on that server, once per gap', () => {
    const db = getDb();
    redeemCode(db, issueCode(db, A, 'EU #1', BOB, T)!, 'd1', T);
    redeemCode(db, issueCode(db, B, 'Other', ANN, T)!, 'd2', T);
    expect(raidRecipients(db, A, [BOB, ANN], T)).toEqual(['d1']);
    expect(raidRecipients(db, A, [BOB], T + 1000)).toEqual([]);
    expect(raidRecipients(db, A, [BOB], T + DM_GAP_MS)).toEqual(['d1']);
    expect(raidRecipients(db, B, [BOB], T + DM_GAP_MS)).toEqual([]); // Bob linked on A only
  });

  it('relay → /link → raid DM, end to end through the routes', async () => {
    const res = await relayed({ install_id: A, server: 'EU #1', kind: 'code', steam_id: BOB });
    const { code } = await res.json() as { code: string };
    expect(code).toMatch(/^[A-Z2-9]{8}$/);

    expect((await interactions(signed({ type: 1 }))).status).toBe(200);
    const bad = generateKeyPairSync('ed25519').privateKey;
    expect((await interactions(signed({ type: 1 }, bad))).status).toBe(401);
    // a body sent without Content-Length is bounded too
    const big = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(20_000)); c.close(); } });
    expect((await interactions(new Request('http://localhost/api/discord/interactions', { method: 'POST', body: big, duplex: 'half' } as RequestInit))).status).toBe(413);

    const link = await interactions(signed({ type: 2, data: { name: 'link', options: [{ name: 'code', value: code }] }, member: { user: { id: 'd1' } } }));
    expect(((await link.json()) as { data: { content: string } }).data.content).toContain('Linked to EU \\#1');

    fetchMock.mockClear();
    const raid = await relayed({ install_id: A, server: 'EU #1', kind: 'raid', owners: [BOB], attacker: 'Gizmo', target: 'Metal Door' });
    expect(await raid.json()).toEqual({ sent: 1 });
    const message = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/channels/dm1/messages'));
    expect(JSON.parse(message![1].body as string).content).toBe(String.raw`🚨 Your base on **EU \#1** is being raided!`); // markdown escaped

    const unlink = await interactions(signed({ type: 2, data: { name: 'unlink' }, user: { id: 'd1' } }));
    expect(((await unlink.json()) as { data: { content: string } }).data.content).toMatch(/Alerts stopped.*even after \/unlink/);
  });

  it('keeps who is who after /unlink, proven only from an official server, until erased', async () => {
    const db = getDb();
    db.prepare('UPDATE servers SET install_id = ? WHERE id = 1').run(A);
    const link = async (install: string, user: object) => {
      const code = issueCode(db, install, 'S', BOB, Date.now())!;
      await interactions(signed({ type: 2, data: { name: 'link', options: [{ name: 'code', value: code }] }, user }));
    };
    const accounts = () => db.prepare('SELECT discord_id AS id, discord_name AS name, official FROM discord_accounts ORDER BY discord_id').all();
    await link(B, { id: 'd1', username: 'bob_old' });
    expect(accounts()).toEqual([{ id: 'd1', name: 'bob_old', official: 0 }]);
    await link(A, { id: 'd1', username: 'bob_new' });
    await link(B, { id: 'd1', username: 'bob_new' }); // a later community link does not take the proof away
    await link(B, { id: 'd2' });
    expect(accounts()).toEqual([{ id: 'd1', name: 'bob_new', official: 1 }, { id: 'd2', name: null, official: 0 }]);

    await interactions(signed({ type: 2, data: { name: 'unlink' }, user: { id: 'd1' } }));
    expect(raidRecipients(db, A, [BOB], Date.now())).toEqual([]);
    expect(accounts()).toHaveLength(2);

    const ask = (b: object) => erase(new Request('http://localhost/api/players/erase-discord', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }));
    expect((await ask({ steamId: 'x' })).status).toBe(400);
    expect((await ask({ steamId: BOB })).status).toBe(200);
    expect(accounts()).toEqual([]);
    expect(raidRecipients(db, B, [BOB], Date.now())).toEqual([]);
    expect((await ask({ steamId: BOB })).status).toBe(404);
  });

  it('one Discord account per game account on the official servers: a second one is refused and gets no alert', () => {
    const db = getDb();
    db.prepare('UPDATE servers SET install_id = ? WHERE id = 1').run(A);
    expect(redeemCode(db, issueCode(db, B, 'Other', BOB, T)!, 'claim', T)).toEqual({ server: 'Other' }); // a community claim blocks nothing
    expect(redeemCode(db, issueCode(db, A, 'EU #1', BOB, T)!, 'd1', T)).toEqual({ server: 'EU #1' });
    const code = issueCode(db, A, 'EU #1', BOB, T)!;
    expect(redeemCode(db, code, 'victim', T)).toEqual({ server: 'EU #1', taken: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM discord_accounts WHERE discord_id = 'victim'").get()).toEqual({ n: 0 });
    expect(raidRecipients(db, A, [BOB], T)).toEqual(['d1']);
    expect(redeemCode(db, code, 'd1', T)).toEqual({ server: 'EU #1' }); // the refused code is still good for the right account
    expect(redeemCode(db, issueCode(db, B, 'Other', BOB, T)!, 'victim', T)).toEqual({ server: 'Other' }); // elsewhere: a claim, never a ban
  });

  it('the relay is off without the Discord settings and checks its body', async () => {
    expect((await relayed({ install_id: A, server: 'x', kind: 'code', steam_id: 'bot:1' })).status).toBe(400);
    delete process.env.DISCORD_PUBLIC_KEY;
    expect((await relayed({ install_id: A, server: 'x', kind: 'code', steam_id: BOB })).status).toBe(404);
  });
});
