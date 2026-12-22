'use client';

import { useEffect, useLayoutEffect } from 'react';
import { serverUp } from '@/lib/server-up';
import './globals.css';

const LAST_KEY = 'auto-reload';
const FIRST_MS = 1000;
const AGAIN_MS = 30_000;
const RECENT_MS = 60_000;

/**
 * Replaces the whole page when it breaks, mostly an automatic refresh whose answer was cut half-way (server restarting for a
 * new version, network lost). The page reloads by itself once the server answers; if it broke again within a minute of such a
 * reload, it waits 30 s, so a page that always fails does not loop. It has its own <html>: no layout, no LangProvider here,
 * so it is in English whatever the chosen language.
 */
export default function GlobalError({ error }: { error: unknown }) {
  useLayoutEffect(() => {
    (window as { __applyMode?: () => void }).__applyMode?.();
  }, []);

  useEffect(() => {
    console.error(error);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(LAST_KEY)) || 0;
    } catch {
      // Storage refused: treated as a first failure.
    }
    const attempt = async () => {
      const up = await serverUp();
      if (gone) return;
      if (!up) {
        timer = setTimeout(attempt, 3000);
        return;
      }
      try {
        sessionStorage.setItem(LAST_KEY, String(Date.now()));
      } catch {
        // Same: reload anyway.
      }
      location.reload();
    };
    timer = setTimeout(attempt, Date.now() - last < RECENT_MS ? AGAIN_MS : FIRST_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [error]);

  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <main role="alert" className="mx-auto flex min-h-screen max-w-md flex-col items-start justify-center gap-4 px-4">
          <title>Rust Legacy Ops</title>
          <h1 className="text-2xl font-bold">Reconnecting…</h1>
          <p className="text-muted">This page reloads by itself as soon as the server answers.</p>
          <button type="button" onClick={() => location.reload()} className="bg-accent-strong px-4 py-2 font-bold text-white">Reload</button>
        </main>
      </body>
    </html>
  );
}
