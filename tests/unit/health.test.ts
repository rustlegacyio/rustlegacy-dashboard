import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, dynamic } from '@/app/api/health/route';
import { resetDb } from '@/lib/db/instance';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-health-'));
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe('GET /api/health', () => {
  it('is force-dynamic', () => expect(dynamic).toBe('force-dynamic'));

  it('answers 200 with { ok: true } when the database opens', async () => {
    process.env.DATA_DIR = dir;
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('answers 503 with { ok: false } and no details when the data dir is unusable', async () => {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, 'x');
    process.env.DATA_DIR = join(file, 'sub'); // a directory below a regular file cannot be created
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
  });

  it('answers 503 when DATA_DIR is not set', async () => {
    delete process.env.DATA_DIR;
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
  });
});
