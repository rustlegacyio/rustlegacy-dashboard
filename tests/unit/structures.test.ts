import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch } from '@/lib/ingest/apply';
import { getBases } from '@/lib/queries/structures';
import { parseMapParams } from '@/lib/screens/map-params';
import { getMapView } from '@/lib/screens/map-view';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-st-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
/** Applies one `[Structures]` line for `server` at `ts`; `payload` is the raw JSON text. */
const report = (server: 1 | 2, ts: number, payload: string) =>
  applyBatch(db, { agent_version: 't', batch: [{ server, cursor: `c${++n}`, ts, line: `12:00:00 Generic  [Structures] ${payload}` }] }, ts);
const rows = (server: number) => db.prepare('SELECT ts, json FROM structure_snapshots WHERE server = ?').all(server) as { ts: number; json: string }[];
const base = (o: string | null, f: unknown[]) => JSON.stringify({ ...(o ? { o } : {}), m: 'wood', n: f.length + 2, f });

describe('[Structures] ingestion', () => {
  it('keeps only the latest snapshot per server', () => {
    report(1, 100, `[${base('A', [[1, 2, 0]])}]`);
    report(1, 200, `[${base('A', [[1, 2, 0], [6, 2, 0]])}]`);
    expect(rows(1).map((r) => r.ts)).toEqual([200]);
  });

  it('a late snapshot does not replace a newer one', () => {
    report(1, 200, `[${base('A', [[1, 2, 0], [6, 2, 0]])}]`);
    report(1, 100, `[${base('A', [[1, 2, 0]])}]`);
    expect(getBases(db).bases).toHaveLength(1);
    expect(getBases(db).bases[0].foundations).toHaveLength(2);
    expect(getBases(db).reportedAt[1]).toBe(200);
  });

  it('servers are independent', () => {
    report(1, 100, `[${base('A', [[1, 2, 0]])}]`);
    report(2, 90, `[${base('B', [[9, 9, 0]])}]`);
    const { bases, reportedAt } = getBases(db);
    expect(bases.map((b) => [b.server, b.owner])).toEqual([[1, 'A'], [2, 'B']]);
    expect(reportedAt).toEqual({ 1: 100, 2: 90 });
  });

  it('an empty snapshot clears the bases but still counts as a report', () => {
    report(1, 100, `[${base('A', [[1, 2, 0]])}]`);
    report(1, 160, '[]');
    expect(getBases(db)).toEqual({ bases: [], reportedAt: { 1: 160 } });
  });

  it('skips invalid entries and reads a missing owner as null', () => {
    report(1, 100, `[{"m":"wood","n":3},"junk",{"o":"A","m":"wood","n":2,"f":[[1,"a",3],[null,2,0],[4,5]]},`
      + `${base(null, [[10, 20, 30]])},{"o":"C","n":"x","f":[[7,8,9]]}]`);
    const { bases } = getBases(db);
    expect(bases).toEqual([
      { server: 1, ts: 100, owner: null, material: 'wood', pieces: 3, foundations: [[10, 20, 30]] },
      { server: 1, ts: 100, owner: 'C', material: null, pieces: 0, foundations: [[7, 8, 9]] },
    ]);
  });

  it('stores a short stub in raw_logs, not the whole report, and still ignores a redelivery', () => {
    const payload = `[${base('A', [[1, 2, 0], [6, 2, 0]])}]`;
    expect(report(1, 100, payload)).toEqual({ accepted: 1, ignored: 0 });
    const raw = db.prepare("SELECT line FROM raw_logs WHERE line LIKE '[Structures]%'").all() as { line: string }[];
    expect(raw).toHaveLength(1);
    expect(raw[0].line).toMatch(/^\[Structures\] 1 bases, \d+ chars$/);
    expect(raw[0].line).not.toContain('"f"');
    expect(report(1, 100, payload)).toEqual({ accepted: 0, ignored: 1 });
    expect(rows(1)).toHaveLength(1);
  });

  it('returns nothing before the first report', () => {
    expect(getBases(db)).toEqual({ bases: [], reportedAt: {} });
  });
});

describe('bases on the map', () => {
  const now = 1_700_000_000_000;
  const view = (sp: Record<string, string> = {}) => getMapView(db, parseMapParams({ kinds: 'bases', ...sp }, now), now);
  const layer = (v: ReturnType<typeof view>) => v.layers.find((l) => l.kind === 'bases');
  const SNAP = `[${base('A', [[10, 20, 0], [15, 20, 0]])}]`;

  it('draws one point per foundation', () => {
    report(1, now - 60_000, SNAP);
    const v = view();
    expect(layer(v)?.xy).toEqual([10, 20, 15, 20]);
    expect(v.total).toBe(2);
  });

  it('puts the foundations in the heat map in heat mode', () => {
    report(1, now - 60_000, SNAP);
    const v = view({ mode: 'heat' });
    expect(layer(v)).toBeUndefined();
    expect(v.heat).toMatchObject({ total: 2, max: 2, kinds: ['bases'] }); // both in the same 50 m cell
    expect(v.total).toBe(2);
  });

  it('honours the server filter and the kinds', () => {
    report(1, now - 60_000, SNAP);
    expect(layer(view({ server: '2' }))?.xy).toEqual([]);
    expect(getMapView(db, parseMapParams({ kinds: 'deaths' }, now), now).layers.some((l) => l.kind === 'bases')).toBe(false);
  });

  it('an empty report empties the layer', () => {
    report(1, now - 120_000, SNAP);
    report(1, now - 60_000, '[]');
    const v = view();
    expect(layer(v)?.xy).toEqual([]);
    expect(v.basesAgeMs).toBe(60_000);
  });

  it('counts foundations outside the bounds instead of drawing them', () => {
    report(1, now - 60_000, `[${base('A', [[10, 20, 0], [9000, 0, 0]])}]`);
    const v = view();
    expect(layer(v)?.xy).toEqual([10, 20]);
    expect(v.outside).toBe(1);
  });

  it('reports the age of the oldest report shown, or null without any', () => {
    expect(view().basesAgeMs).toBeNull();
    report(1, now - 30_000, SNAP);
    report(2, now - 700_000, `[${base('B', [[1, 1, 0]])}]`);
    expect(view().basesAgeMs).toBe(700_000);
    expect(view({ server: '1' }).basesAgeMs).toBe(30_000);
  });

});
