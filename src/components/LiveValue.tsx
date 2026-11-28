'use client';

import { useEffect, useRef, useState } from 'react';

/** "1 485", "1,485", "12": a whole number with group separators only (units, decimals and dashes are shown as they come). */
const WHOLE = /^\d{1,3}(?:[ ,.  ]\d{3})*$|^\d+$/;
const digits = (v: string) => Number(v.replace(/\D/g, ''));

/** `n` written like `like`: same group separator, or none. */
function format(n: number, like: string): string {
  const sep = like.match(/\D/)?.[0];
  const s = String(Math.round(n));
  return sep ? s.replace(/\B(?=(\d{3})+(?!\d))/g, sep) : s;
}

/**
 * A KPI value that eases to its new figure and lights up when a live refresh changes it. The first paint shows the server's
 * value as is (no flicker on hydration); with reduced motion the new value just replaces the old one.
 */
export function LiveValue({ value }: { value: string }) {
  const [shown, setShown] = useState(value);
  const [flash, setFlash] = useState(0);
  const prev = useRef(value);
  useEffect(() => {
    const from = prev.current;
    prev.current = value;
    if (from === value) return;
    setFlash((f) => f + 1);
    if (!WHOLE.test(from) || !WHOLE.test(value) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const a = digits(from);
    const b = digits(value);
    const start = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 700);
      setShown(k < 1 ? format(a + (b - a) * (1 - (1 - k) ** 3), value) : value);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span key={flash} className={flash ? 'value-flash' : undefined}>{shown}</span>;
}
