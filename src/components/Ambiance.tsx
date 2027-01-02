'use client';

import { useEffect, useRef } from 'react';
import { contour } from '@/lib/contours';

export type ActivityPing = { kind: string; server: number };
/** Window event fired by LiveRefresh with the activity lines of each ingested batch. */
export const ACTIVITY_EVENT = 'rl:activity';

const STEP = 12; // px between noise samples
const LEVELS = 14;
const FPS = 20;
const PING_S = 2.4;
const ECHO_S = 3.2;
const COMBAT = new Set(['KILL', 'BOT_KILL', 'SLEEPER_KILL', 'DEATH', 'BOT_DEATH']);

function hash(x: number, y: number) {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return h - Math.floor(h);
}
function vnoise(x: number, y: number) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const relief = (x: number, y: number) => vnoise(x, y) * 0.6 + vnoise(x * 2.1 + 5, y * 2.1) * 0.28 + vnoise(x * 4.3, y * 4.3 + 9) * 0.12;

/**
 * Header band behind the page title: contour lines of an island drifting slowly, every fifth line
 * stronger as on a survey map, and a square marker for each activity event received live (rust for
 * combat, green for a join, grey otherwise; server #1 on the left, #2 on the right). Between live events,
 * fainter echoes of the latest real events (`recent`) surface at random every few seconds. Never in front of
 * data: it sits behind the page and fades out before the first panels. Still under reduced motion, paused
 * while the tab is hidden.
 */
export function Ambiance({ recent }: { recent: ActivityPing[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const recentRef = useRef(recent);
  useEffect(() => {
    recentRef.current = recent;
  }, [recent]);

  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    const host = cv.parentElement!;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    let W = 0, H = 0, t = 0, last = 0, raf = 0, seen = true;
    let col: Record<'topo' | 'index' | 'combat' | 'join' | 'other' | 'mono', string> = { topo: '', index: '', combat: '', join: '', other: '', mono: '' };
    const pings: { x: number; y: number; t0: number; label: string; c: string; echo: boolean }[] = [];
    let nextEcho = 1.2;
    let lineBase = -1, lineCols = 0, lineRows = 0, minor = new Path2D(), major = new Path2D();
    const place = (a: ActivityPing, echo: boolean) => {
      const [x0, x1] = a.server === 1 ? [W * 0.2, W * 0.6] : [W * 0.6, W];
      const c = COMBAT.has(a.kind) ? col.combat : a.kind === 'JOIN' ? col.join : col.other;
      pings.push({ x: x0 + (x1 - x0) * (0.08 + Math.random() * 0.84), y: 20 + Math.random() * H * 0.45, t0: t, label: a.kind, c, echo });
    };

    const readTokens = () => {
      const s = getComputedStyle(document.documentElement);
      const v = (k: string) => s.getPropertyValue(k).trim();
      col = { topo: v('--topo'), index: v('--topo-index'), combat: v('--accent-bright'), join: v('--good'), other: v('--muted'), mono: v('--font-jetbrains-mono') || 'monospace' };
    };
    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      W = host.clientWidth;
      H = W < 640 ? 200 : 260;
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = () => {
      const pan = t * 5;
      const cols = Math.ceil(W / STEP) + 2, rows = Math.ceil(H / STEP) + 1, base = Math.floor(pan / STEP), off = -(pan % STEP);
      // The lines only slide between two grid steps (2.4 s): their geometry is worked out once per step.
      if (base !== lineBase || cols !== lineCols || rows !== lineRows) {
        lineBase = base;
        lineCols = cols;
        lineRows = rows;
        const f: number[][] = [];
        for (let j = 0; j < rows; j++) {
          const r: number[] = [];
          for (let i = 0; i < cols; i++) r.push(relief((base + i) * STEP / 190, (j * STEP) / 190));
          f.push(r);
        }
        minor = new Path2D();
        major = new Path2D();
        for (let L = 0; L < LEVELS; L++) {
          const p = L % 5 === 2 ? major : minor;
          contour((i, j) => f[j][i], cols, rows, 0.22 + L * 0.042, (x1, y1, x2, y2) => {
            p.moveTo(x1 * STEP, y1 * STEP);
            p.lineTo(x2 * STEP, y2 * STEP);
          });
        }
      }
      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.translate(off, 0);
      ctx.strokeStyle = col.topo;
      ctx.lineWidth = 1;
      ctx.stroke(minor);
      ctx.strokeStyle = col.index;
      ctx.lineWidth = 1.5;
      ctx.stroke(major);
      ctx.restore();
      // Fade towards the panels and under the title.
      ctx.globalCompositeOperation = 'destination-out';
      const g = ctx.createLinearGradient(0, H * 0.4, 0, H);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      const g2 = ctx.createLinearGradient(0, 0, W * 0.45, 0);
      g2.addColorStop(0, 'rgba(0,0,0,0.75)');
      g2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W * 0.45, H);
      ctx.globalCompositeOperation = 'source-over';
      for (let i = pings.length - 1; i >= 0; i--) {
        const p = pings[i], age = t - p.t0, life = p.echo ? ECHO_S : PING_S;
        if (age > life) {
          pings.splice(i, 1);
          continue;
        }
        const e = 1 - Math.pow(1 - Math.min(1, age / 1.2), 3), r = 4 + e * (p.echo ? 11 : 18);
        // Echoes fade in and out at half strength; live events start at full strength.
        ctx.globalAlpha = p.echo ? 0.5 * Math.sin((Math.PI * age) / life) : 1 - age / life;
        ctx.strokeStyle = ctx.fillStyle = p.c;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(p.x - r, p.y - r, r * 2, r * 2);
        ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
        // Label right of the square at its final size (it does not slide while the square grows), centred on it.
        ctx.font = `600 11px ${col.mono}`;
        ctx.textBaseline = 'middle';
        ctx.fillText(p.label, p.x + 4 + (p.echo ? 11 : 18) + 6, p.y);
        ctx.textBaseline = 'alphabetic';
      }
      ctx.globalAlpha = 1;
    };

    const running = () => seen && !document.hidden && !reduce.matches;
    const frame = (ts: number) => {
      raf = 0;
      if (!running()) return;
      if (ts - last >= 1000 / FPS) {
        t += Math.min(0.1, (ts - last) / 1000);
        last = ts;
        const pool = recentRef.current;
        if (t >= nextEcho && pool.length && pings.filter((p) => p.echo).length < 3) {
          place(pool[Math.floor(Math.random() * pool.length)], true);
          nextEcho = t + 1.4 + Math.random() * 3.2;
        }
        draw();
      }
      raf = requestAnimationFrame(frame);
    };
    const sync = () => {
      if (running()) {
        if (!raf) {
          last = performance.now();
          raf = requestAnimationFrame(frame);
        }
      } else draw(); // one still frame
    };

    const onActivity = (e: Event) => {
      if (!running()) return; // paused (scrolled away, hidden tab): t is frozen, queued pings would all burst on return
      for (const a of ((e as CustomEvent<ActivityPing[]>).detail ?? []).slice(0, 8)) place(a, false);
    };

    readTokens();
    resize();
    sync();
    const ro = new ResizeObserver(() => {
      resize();
      if (!running()) draw();
    });
    ro.observe(host);
    const io = new IntersectionObserver(([en]) => {
      seen = en.isIntersecting;
      sync();
    });
    io.observe(cv);
    const mo = new MutationObserver(() => {
      readTokens();
      if (!running()) draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', sync);
    window.addEventListener(ACTIVITY_EVENT, onActivity);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reduce.removeEventListener('change', sync);
      window.removeEventListener(ACTIVITY_EVENT, onActivity);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 w-full" />;
}
