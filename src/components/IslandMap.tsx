'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { contour, gaussianBlur } from '@/lib/contours';
import { ICON_PATHS } from '@/lib/icons';
import { gridLines, HEAT_LEVELS, HEAT_STOPS, layersToPixels, type Layer, MAP_KINDS, type MapKind } from '@/lib/map/layers';
import { HEAT_GRID } from '@/lib/queries/map';
import type { MapView } from '@/lib/screens/map-view';
import { MAP_BOUNDS, worldToMap } from '@/lib/map/projection';
import { Icon } from './Icon';
import { useT } from './LangProvider';

// Back to front: the many, quiet kinds first, the rare, important ones on top.
const DRAW_ORDER = ['bases', 'builds', 'players', 'kills', 'bots', 'deaths'] as const;
const TILE = 15; // icon tile, CSS px
const R = TILE / 2;
const DOT = 6; // a dense layer is drawn as small squares until zoomed in
const DENSE = 150;
const EVENTS = new Set<string>(['deaths', 'kills', 'builds']);
const DENSE_ZOOM = 2;
const G = HEAT_GRID;

type Heat = NonNullable<MapView['heat']>;

function cssVar(name: string, fallback: string): string {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * Heat as a smooth field: counts per 50 m cell (row 0 = north), Gaussian-blurred over about 70 m,
 * then sqrt(value / max) so a quiet spot still shows next to the busiest one. 0 = nothing, 1 = busiest.
 */
export function heatField(heat: Pick<Heat, 'cells'>): Float32Array {
  const raw = new Float32Array(G * G);
  for (let i = 0; i + 2 < heat.cells.length; i += 3) raw[(G - 1 - heat.cells[i + 1]) * G + heat.cells[i]] += heat.cells[i + 2];
  const f = gaussianBlur(raw, G, G, 1.4);
  let m = 0;
  for (const v of f) m = Math.max(m, v);
  for (let i = 0; i < f.length; i++) f[i] = m > 0 ? Math.sqrt(f[i] / m) : 0;
  return f;
}

/** 256-entry RGBA ramp from HEAT_STOPS (colours read from the current theme), transparent at 0. */
function heatLut(): Uint8ClampedArray {
  const stops = [{ t: 0, c: rgb(cssVar(HEAT_STOPS[0].token, '#7a2e1c')), a: 0 }, ...HEAT_STOPS.map((s) => ({ t: s.t, c: rgb(cssVar(s.token, '#ff7a5c')), a: s.alpha }))];
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const j = Math.max(1, stops.findIndex((s) => s.t >= t));
    const [lo, hi] = [stops[j - 1], stops[j] ?? stops[stops.length - 1]];
    const u = hi.t === lo.t ? 1 : (t - lo.t) / (hi.t - lo.t);
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = lo.c[c] + (hi.c[c] - lo.c[c]) * u;
    lut[i * 4 + 3] = 255 * (lo.a + (hi.a - lo.a) * u);
  }
  return lut;
}

/** One sprite per kind: an icon tile (fill = kind colour, outline and icon = map background), and a small square. */
function sprites(dpr: number, bar: string) {
  const make = (size: number, paint: (c: CanvasRenderingContext2D) => void) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = Math.ceil(size * dpr);
    const c = cv.getContext('2d')!;
    c.scale(dpr, dpr);
    paint(c);
    return cv;
  };
  return new Map(MAP_KINDS.map((k) => {
    const color = cssVar(`--map-${k.key}`, k.color);
    const tile = make(TILE, (c) => {
      c.fillStyle = color;
      c.fillRect(0.5, 0.5, TILE - 1, TILE - 1);
      c.strokeStyle = bar;
      c.lineWidth = 1;
      c.strokeRect(0.5, 0.5, TILE - 1, TILE - 1);
      const s = (TILE - 4) / 16;
      c.translate(2, 2);
      c.scale(s, s);
      c.lineWidth = 2.1;
      c.lineCap = 'square';
      c.lineJoin = 'miter';
      c.stroke(new Path2D(ICON_PATHS[k.icon]));
    });
    const dot = make(DOT, (c) => {
      c.fillStyle = color;
      c.fillRect(0, 0, DOT, DOT);
      c.strokeStyle = bar;
      c.lineWidth = 1;
      c.strokeRect(0.5, 0.5, DOT - 1, DOT - 1);
    });
    return [k.key, { tile, dot }];
  }));
}

/** Pan and zoom, in CSS pixels: screen = base * k + (x, y). k = 1 shows the whole island. */
type View = { k: number; x: number; y: number };
const HOME: View = { k: 1, x: 0, y: 0 };
const MAX_ZOOM = 10;

/** Keeps the zoom in [1, MAX_ZOOM] and the island covering the whole canvas (no empty margin). */
function clampView(v: View, w: number, h: number): View {
  const k = Math.min(MAX_ZOOM, Math.max(1, v.k));
  return { k, x: Math.min(0, Math.max(w - w * k, v.x)), y: Math.min(0, Math.max(h - h * k, v.y)) };
}

/** Zooms by `f` around the canvas point (px, py), which stays under the cursor. */
function zoomAt(v: View, f: number, px: number, py: number, w: number, h: number): View {
  const k = Math.min(MAX_ZOOM, Math.max(1, v.k * f));
  return clampView({ k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k }, w, h);
}

function draw(canvas: HTMLCanvasElement, layers: Layer[], field: Float32Array | null, terrain: HTMLImageElement | null, v: View) {
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  if (cssW === 0 || cssH === 0) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const line = cssVar('--line', '#4a4a50');
  const muted = cssVar('--muted', '#a4a19a');
  const bar = cssVar('--bar', '#232326');
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, cssW, cssH);
  const sx = (px: number) => px * v.k + v.x;
  const sy = (py: number) => py * v.k + v.y;
  // Terrain image (tools/make_dashboard_map.py) and heat follow the zoom; grid, labels and markers keep their size.
  ctx.save();
  ctx.translate(v.x, v.y);
  ctx.scale(v.k, v.k);
  if (terrain) {
    // Grey relief on the theme's paper: multiplied on light, dimmed on dark, so the markers carry the colour.
    // With heat on, the relief steps back further.
    ctx.filter = light ? 'grayscale(1) brightness(1.9) contrast(0.85)' : `grayscale(1) contrast(1.15) brightness(${field ? 0.45 : 0.62})`;
    ctx.globalAlpha = light ? (field ? 0.4 : 0.6) : 1;
    if (light) ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(terrain, 0, 0, cssW, cssH);
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  if (field) {
    // Heat: the smoothed field through the theme ramp, glowing (screen) on dark, inked (multiply) on paper.
    const lut = heatLut();
    const off = document.createElement('canvas');
    off.width = off.height = G;
    const octx = off.getContext('2d')!;
    const img = octx.createImageData(G, G);
    for (let i = 0; i < field.length; i++) img.data.set(lut.subarray(Math.round(field[i] * 255) * 4, Math.round(field[i] * 255) * 4 + 4), i * 4);
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = light ? 'multiply' : 'screen';
    ctx.drawImage(off, 0, 0, cssW, cssH);
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
  if (field) {
    // Isolines on the same field, like the contour lines of the header band; the middle one is stronger.
    ctx.strokeStyle = cssVar(light ? '--heat-4' : '--heat-3', '#f08a3c');
    for (const level of HEAT_LEVELS) {
      ctx.beginPath();
      contour((i, j) => field[j * G + i], G, G, level, (x1, y1, x2, y2) => {
        ctx.moveTo(sx(((x1 + 0.5) / G) * cssW), sy(((y1 + 0.5) / G) * cssH));
        ctx.lineTo(sx(((x2 + 0.5) / G) * cssW), sy(((y2 + 0.5) / G) * cssH));
      });
      ctx.globalAlpha = level === 0.5 ? 0.85 : 0.55;
      ctx.lineWidth = level === 0.5 ? 1.5 : 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  ctx.font = '11px "JetBrains Mono", monospace';
  ctx.fillStyle = muted;
  // Finer grid when zoomed in, so a few lines stay on screen.
  const g = gridLines(v.k >= 5 ? 250 : v.k >= 2.5 ? 500 : 1000);
  const xs = g.xs.map((x) => ({ x, px: sx(worldToMap(x, 0, cssW, cssH).px) })).filter((l) => l.px > 0 && l.px < cssW);
  const ys = g.ys.map((y) => ({ y, py: sy(worldToMap(0, y, cssW, cssH).py) })).filter((l) => l.py > 0 && l.py < cssH);
  ctx.beginPath();
  for (const { px } of xs) {
    ctx.moveTo(Math.round(px) + 0.5, 0);
    ctx.lineTo(Math.round(px) + 0.5, cssH);
  }
  for (const { py } of ys) {
    ctx.moveTo(0, Math.round(py) + 0.5);
    ctx.lineTo(cssW, Math.round(py) + 0.5);
  }
  ctx.stroke();
  ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);
  // Edge values (±2.8 km) are left out on the x axis: they collide with the neighbouring 2 km label on phones.
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  for (const { x, px } of xs) ctx.fillText(`${x / 1000} km`, px, cssH - 4);
  ctx.textAlign = 'left';
  for (const { y, py } of ys) ctx.fillText(`${y / 1000} km`, 4, py - 3);
  if (v.y === 0) {
    ctx.textBaseline = 'top';
    ctx.fillText(`${MAP_BOUNDS.maxY / 1000} km`, 4, 4);
  }

  // Points: icon tiles like the legend. When the events (deaths, kills, builds) are many, they all show as
  // small squares until zoomed in, so the map stays readable; players, bots and bases keep their tiles.
  const sp = sprites(dpr, bar);
  const events = layers.filter((l) => EVENTS.has(l.kind)).reduce((n, l) => n + l.xy.length / 2, 0);
  const crowded = events > DENSE && v.k < DENSE_ZOOM;
  const labels: { x: number; y: number; text: string }[] = [];
  for (const key of DRAW_ORDER) {
    const layer = layers.find((l) => l.kind === key);
    if (!layer || layer.xy.length === 0) continue;
    const dense = crowded && EVENTS.has(key);
    const img = dense ? sp.get(key)!.dot : sp.get(key)!.tile;
    const half = (dense ? DOT : TILE) / 2;
    const px = layersToPixels(layer.xy, cssW, cssH);
    // Names of players and bots: always when few, otherwise once zoomed in.
    const named = layer.names && (layer.names.length <= 30 || v.k >= 2.5);
    for (let i = 0; i + 1 < px.length; i += 2) {
      const [x, y] = [sx(px[i]), sy(px[i + 1])];
      if (x < -TILE || y < -TILE || x > cssW + TILE || y > cssH + TILE) continue;
      ctx.drawImage(img, x - half, y - half, half * 2, half * 2);
      if (named && layer.names![i / 2]) labels.push({ x, y, text: layer.names![i / 2] });
    }
  }
  ctx.font = `600 12px ${cssVar('--font-roboto-condensed', 'sans-serif')}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = bar;
  ctx.fillStyle = cssVar('--text', '#e9e6df');
  for (const l of labels) {
    ctx.strokeText(l.text, l.x + R + 4, l.y);
    ctx.fillText(l.text, l.x + R + 4, l.y);
  }
}

/** Nearest drawn point within 10 px of the canvas point (px, py), for the hover read-out. */
function pick(layers: Layer[], v: View, w: number, h: number, px: number, py: number): { kind: string; name?: string; x: number; y: number } | null {
  let best: { kind: string; name?: string; x: number; y: number } | null = null;
  let bestD = 100;
  for (const layer of layers) {
    const pts = layersToPixels(layer.xy, w, h);
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const d = (pts[i] * v.k + v.x - px) ** 2 + (pts[i + 1] * v.k + v.y - py) ** 2;
      if (d < bestD) {
        bestD = d;
        best = { kind: layer.kind, name: layer.names?.[i / 2], x: layer.xy[i], y: layer.xy[i + 1] };
      }
    }
  }
  return best;
}

/** Heat cell index (0..G-1) of a world coordinate on the x axis, or the y axis (from the south). */
function cellIndex(m: number, yAxis = false): number {
  const [lo, hi] = yAxis ? [MAP_BOUNDS.minY, MAP_BOUNDS.maxY] : [MAP_BOUNDS.minX, MAP_BOUNDS.maxX];
  return Math.min(G - 1, Math.max(0, Math.floor(((m - lo) / (hi - lo)) * G)));
}

/** Canvas point to world metres (inverse of worldToMap under the current pan and zoom). */
function toWorld(v: View, w: number, h: number, px: number, py: number) {
  const { minX, maxX, minY, maxY } = MAP_BOUNDS;
  return { x: minX + (((px - v.x) / v.k) / w) * (maxX - minX), y: maxY - (((py - v.y) / v.k) / h) * (maxY - minY) };
}

const btn = 'num flex h-9 min-w-9 items-center justify-center border border-line bg-bar/90 px-2 text-base text-text hover:bg-line active:brightness-85 disabled:opacity-40';

/**
 * Canvas 2D map: wheel or pinch to zoom, drag to pan, double-click to zoom in, buttons and keys
 * (+, -, 0, arrows) for the same. The text alternative is the aria-label. Redraws when its box is resized.
 */
export function IslandMap({ layers, label, heat = null }: { layers: Layer[]; label: string; heat?: MapView['heat'] }) {
  const t = useT();
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const terrain = useRef<HTMLImageElement | null>(null);
  const layersRef = useRef(layers);
  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);
  const field = useMemo(() => (heat && heat.max > 0 ? heatField(heat) : null), [heat]);
  // Raw count per 50 m cell (key cx * G + cy, cy from the south), for the hover read-out in heat mode.
  const counts = useMemo(() => {
    const m = new Map<number, number>();
    if (heat) for (let i = 0; i + 2 < heat.cells.length; i += 3) m.set(heat.cells[i] * G + heat.cells[i + 1], heat.cells[i + 2]);
    return heat ? m : null;
  }, [heat]);
  const countsRef = useRef(counts);
  useEffect(() => {
    countsRef.current = counts;
  }, [counts]);
  const view = useRef<View>(HOME);
  const [zoom, setZoom] = useState(1);
  const [hover, setHover] = useState<{ x: number; y: number; hit: ReturnType<typeof pick>; cell: number | null } | null>(null);
  const redrawNow = useRef<() => void>(() => {});
  const setView = useCallback((next: (v: View, w: number, h: number) => View) => {
    const canvas = ref.current;
    if (!canvas) return;
    view.current = next(view.current, canvas.clientWidth, canvas.clientHeight);
    setZoom(view.current.k);
    redrawNow.current();
  }, []);
  useEffect(() => {
    const canvas = ref.current;
    const el = box.current;
    if (!canvas || !el) return;
    const redraw = () => {
      view.current = clampView(view.current, canvas.clientWidth, canvas.clientHeight);
      draw(canvas, layers, field, terrain.current, view.current);
    };
    redrawNow.current = redraw;
    redraw();
    if (!terrain.current) {
      const img = new Image();
      img.onload = () => {
        terrain.current = img;
        redrawNow.current();
      };
      img.src = '/map/island.webp';
    }
    const ro = new ResizeObserver(redraw);
    ro.observe(el);
    const mo = new MutationObserver(redraw);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [layers, field]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // React's onWheel is passive: preventDefault (no page scroll) needs a native listener.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      setView((v, w, h) => zoomAt(v, Math.exp(-e.deltaY * 0.0015), p.x, p.y, w, h));
    };
    const pointers = new Map<number, { x: number; y: number }>();
    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
    };
    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) {
        if (e.pointerType === 'mouse') {
          const p = local(e);
          const [w, h] = [canvas.clientWidth, canvas.clientHeight];
          const at = toWorld(view.current, w, h, p.x, p.y);
          const c = countsRef.current;
          // Sum over the 3 x 3 cells around the cursor (150 m): a single 50 m cell is nearly always 0 or 1.
          let cell: number | null = null;
          if (c) {
            const [cx, cy] = [cellIndex(at.x), cellIndex(at.y, true)];
            cell = 0;
            for (let dx = -1; dx <= 1; dx++) {
              for (let dy = -1; dy <= 1; dy++) {
                const [x, y] = [cx + dx, cy + dy];
                if (x >= 0 && y >= 0 && x < G && y < G) cell += c.get(x * G + y) ?? 0;
              }
            }
          }
          setHover({ ...at, hit: pick(layersRef.current, view.current, w, h, p.x, p.y), cell });
        }
        return;
      }
      const p = local(e);
      const others = [...pointers].filter(([id]) => id !== e.pointerId).map(([, q]) => q);
      pointers.set(e.pointerId, p);
      if (others.length === 0) {
        setView((v, w, h) => clampView({ ...v, x: v.x + p.x - prev.x, y: v.y + p.y - prev.y }, w, h));
      } else {
        // Pinch: zoom by the change of distance around the midpoint, pan by the midpoint's move.
        const o = others[0];
        const f = Math.hypot(p.x - o.x, p.y - o.y) / Math.max(1, Math.hypot(prev.x - o.x, prev.y - o.y));
        const [mx, my] = [(p.x + o.x) / 2, (p.y + o.y) / 2];
        const [dx, dy] = [(p.x - prev.x) / 2, (p.y - prev.y) / 2];
        setView((v, w, h) => zoomAt(clampView({ ...v, x: v.x + dx, y: v.y + dy }, w, h), f, mx, my, w, h));
      }
    };
    const onUp = (e: PointerEvent) => pointers.delete(e.pointerId);
    const onDbl = (e: MouseEvent) => {
      const p = local(e);
      setView((v, w, h) => zoomAt(v, 2, p.x, p.y, w, h));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('dblclick', onDbl);
    const onLeave = () => setHover(null);
    canvas.addEventListener('pointerleave', onLeave);
    return () => {
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('dblclick', onDbl);
    };
  }, [setView]);
  const zoomCentre = (f: number) => setView((v, w, h) => zoomAt(v, f, w / 2, h / 2, w, h));
  const onKey = (e: React.KeyboardEvent) => {
    // Browser shortcuts (page zoom, Alt+Left to go back) stay the browser's.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 60;
    const pan = (dx: number, dy: number) => setView((v, w, h) => clampView({ ...v, x: v.x + dx, y: v.y + dy }, w, h));
    const keys: Record<string, () => void> = {
      '+': () => zoomCentre(1.5), '=': () => zoomCentre(1.5), '-': () => zoomCentre(1 / 1.5), '0': () => setView(() => HOME),
      ArrowLeft: () => pan(step, 0), ArrowRight: () => pan(-step, 0), ArrowUp: () => pan(0, step), ArrowDown: () => pan(0, -step),
    };
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };
  return (
    <div ref={box} className="relative mx-auto aspect-square w-full max-w-[calc(100vh-13rem)]">
      <canvas
        ref={ref} role="img" aria-label={label} tabIndex={0} onKeyDown={onKey}
        className={`block h-full w-full touch-none border border-line ${zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
      >
        {label}
      </canvas>
      <div className="absolute right-2 top-2 flex flex-col gap-1">
        <button type="button" aria-label={t.map.zoomIn} title={`${t.map.zoomIn} (+)`} className={btn} disabled={zoom >= MAX_ZOOM} onClick={() => zoomCentre(1.5)}><Icon name="plus" size={14} /></button>
        <button type="button" aria-label={t.map.zoomOut} title={`${t.map.zoomOut} (-)`} className={btn} disabled={zoom <= 1} onClick={() => zoomCentre(1 / 1.5)}><Icon name="minus" size={14} /></button>
        <button type="button" aria-label={t.map.fit} title={`${t.map.fit} (0)`} className={btn} disabled={zoom <= 1} onClick={() => setView(() => HOME)}><Icon name="fit" size={14} /></button>
      </div>
      {zoom > 1 ? <p aria-hidden="true" className="num pointer-events-none absolute left-2 top-2 bg-bar/85 px-1.5 text-xs text-muted">×{zoom.toFixed(1)}</p> : null}
      {hover ? (
        <p aria-hidden="true" className="num pointer-events-none absolute bottom-6 left-2 flex items-center gap-2 bg-bar/90 px-2 py-1 text-xs text-text">
          {hover.hit ? (
            <>
              <span className="font-sans text-[13px] font-bold">{hover.hit.name ?? t.map.one[hover.hit.kind as MapKind]}</span>
              <span className="text-muted">{`x ${hover.hit.x} · y ${hover.hit.y}`}</span>
            </>
          ) : (
            <>
              {hover.cell !== null ? (
                <span className="font-sans text-[13px] font-bold">{t.map.cellEvents(hover.cell)}</span>
              ) : null}
              <span className="text-muted">{`x ${Math.round(hover.x)} · y ${Math.round(hover.y)}`}</span>
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}
