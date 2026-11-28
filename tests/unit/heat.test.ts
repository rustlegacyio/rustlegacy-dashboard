import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '@/lib/i18n/fr';

import { MapLayers } from '@/components/MapLegend';
import { openDb, type Db } from '@/lib/db/client';
import { mapAriaLabel } from '@/lib/map/layers';
import { HEAT_GRID, getHeatCells } from '@/lib/queries/map';
import { mapHref, parseMapParams } from '@/lib/screens/map-params';
import { getMapView } from '@/lib/screens/map-view';

const T = 1_700_000_000_000;
let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-heat-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const ev = (kind: string, x: number | null, y: number | null, o: { server?: number; ts?: number } = {}) =>
  db
    .prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(o.server ?? 1, o.ts ?? T, kind, null, null, x, y, 0, null, `h${++n}`);
const triples = (cells: number[]) => {
  const out: number[][] = [];
  for (let i = 0; i + 2 < cells.length; i += 3) out.push([cells[i], cells[i + 1], cells[i + 2]]);
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
};

describe('getHeatCells', () => {
  it('bins events in 50 m cells from the south-west corner, borders included', () => {
    ev('DEATH', 0, 0);
    ev('DEATH', 49, 49); // same cell as (0, 0)
    ev('DEATH', 50, 0);
    ev('DEATH', 2800, 2800); // north-east corner: last cell, not a 113th one
    ev('DEATH', -2800, -2800);
    ev('DEATH', 3000, 0); // outside the bounds
    ev('DEATH', null, null); // no position
    ev('KILL', 0, 0); // other kind
    const h = getHeatCells(db, { kinds: ['DEATH'], sinceMs: 0 });
    expect(HEAT_GRID).toBe(112);
    expect(triples(h.cells)).toEqual([[0, 0, 1], [56, 56, 2], [57, 56, 1], [111, 111, 1]]);
    expect(h.max).toBe(2);
    expect(h.total).toBe(5);
  });

  it('filters by period and server and sums several kinds', () => {
    ev('DEATH', 10, 10, { ts: T - 10 });
    ev('KILL', 10, 10, { ts: T });
    ev('KILL', 10, 10, { ts: T, server: 2 });
    expect(getHeatCells(db, { kinds: ['DEATH', 'KILL'], sinceMs: T - 5 }).total).toBe(2);
    expect(getHeatCells(db, { kinds: ['DEATH', 'KILL'], sinceMs: 0, servers: [2] }).total).toBe(1);
    expect(triples(getHeatCells(db, { kinds: ['DEATH', 'KILL'], sinceMs: 0 }).cells)).toEqual([[56, 56, 3]]);
  });

  it('is empty without kinds or events (no division by zero downstream)', () => {
    ev('DEATH', 10, 10);
    expect(getHeatCells(db, { kinds: [], sinceMs: 0 })).toEqual({ cells: [], max: 0, total: 0 });
    expect(getHeatCells(db, { kinds: ['BUILD'], sinceMs: 0 })).toEqual({ cells: [], max: 0, total: 0 });
  });
});

describe('heat mode params', () => {
  it('reads mode=heat and falls back to points', () => {
    expect(parseMapParams({ mode: 'heat' }, T).mode).toBe('heat');
    expect(parseMapParams({ mode: 'x' }, T).mode).toBe('points');
    expect(parseMapParams({}, T).mode).toBe('points');
  });
  it('writes mode=heat in the href only when it is not the default', () => {
    const p = parseMapParams({}, T);
    expect(mapHref({ ...p, mode: 'heat' })).toBe('/map?mode=heat');
    expect(mapHref({ ...p, mode: 'points' })).toBe('/map');
  });
});

describe('getMapView in heat mode', () => {
  const view = (sp: Record<string, string> = {}) => getMapView(db, parseMapParams({ mode: 'heat', ...sp }, T), T);

  it('replaces the event and foundation layers by one heat map and keeps the point layers', () => {
    ev('DEATH', 10, 10);
    ev('KILL', 10, 10);
    ev('BUILD', 700, 700);
    db.prepare('INSERT INTO structure_snapshots (server, ts, json) VALUES (?, ?, ?)').run(1, T, '[{"o":"A","m":"wood","n":1,"f":[[5,5,0]]}]');
    const v = view();
    expect(v.layers.map((l) => l.kind)).toEqual(['players', 'bots']); // no deaths, kills, builds, bases point layers
    expect(v.heat).toMatchObject({ total: 4, max: 3, kinds: ['deaths', 'kills', 'builds', 'bases'] }); // the foundation shares the (10, 10) cell
    expect(v.total).toBe(4);
    expect(v.capped).toBe(false);
  });

  it('is not capped at 5000 points', () => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    for (let i = 0; i < 5001; i++) ins.run(1, T - i, 'DEATH', null, null, 1, 1, 0, null, `k${i}`);
    db.exec('COMMIT');
    const v = view({ kinds: 'deaths' });
    expect(v.heat?.total).toBe(5001);
    expect(v.capped).toBe(false);
  });

  it('has no heat in points mode, nor when no event kind is selected', () => {
    ev('DEATH', 10, 10);
    expect(getMapView(db, parseMapParams({ kinds: 'deaths' }, T), T).heat).toBeNull();
    expect(view({ kinds: 'bots' }).heat).toBeNull();
  });

  it('keeps an empty heat (no division by zero) when the selected kinds have no event', () => {
    const v = view({ kinds: 'deaths' });
    expect(v.heat).toEqual({ cells: [], max: 0, total: 0, kinds: ['deaths'] });
    expect(v.total).toBe(0);
  });
});

describe('heat mode screens', () => {
  it('the legend says « chaleur » for event kinds and draws a scale', () => {
    ev('DEATH', 10, 10);
    ev('DEATH', 12, 12);
    const p = parseMapParams({ mode: 'heat' }, T);
    const html = renderToString(createElement(MapLayers, { t: fr, view: getMapView(db, p, T), params: p }));
    expect(html).toContain('chaleur');
    expect(html).toContain('Échelle de chaleur, 0 à 2');
  });
  it('layer links keep the heat mode', () => {
    const p = parseMapParams({ mode: 'heat' }, T);
    const html = renderToString(createElement(MapLayers, { t: fr, view: getMapView(db, p, T), params: p }));
    expect(html).toMatch(/href="\/map\?kinds=[^"]*&amp;mode=heat"/);
  });
});

describe('heat mode text alternatives', () => {
  const heatView = () => getMapView(db, parseMapParams({ mode: 'heat', kinds: 'deaths,kills' }, T), T);

  it('the canvas label says what the heat shows', () => {
    ev('DEATH', 10, 10);
    ev('KILL', 12, 12);
    const v = heatView();
    expect(mapAriaLabel(v.layers, v.heat, fr)).toContain("Chaleur des morts, kills : 2 événements, jusqu'à 2 par case de 50 m.");
    expect(mapAriaLabel(v.layers, undefined, fr)).not.toContain('Chaleur');
  });

});
