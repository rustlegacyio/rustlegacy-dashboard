'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ACTIVITY_EVENT, type ActivityPing } from './Ambiance';
import { serverUp } from '@/lib/server-up';
import { useT } from './LangProvider';

type State = 'connecting' | 'live' | 'retry' | 'closed';
const DEBOUNCE_MS = 2000;
const POLL_MS = 15_000;

/**
 * Opens the SSE stream and asks the server components to re-read the database (debounced to
 * once per 2 s). A 15 s poll also refreshes, so the silence banner appears even when no event comes.
 * A page nobody sees (hidden tab, minimised window) does not refresh: it catches up as soon as it is shown again.
 * No answer from the server: the page stays as it is until the next try (serverUp).
 * The connection state is written in words, not only shown by a colour.
 */
export function LiveRefresh() {
  const router = useRouter();
  const t = useT();
  const [state, setState] = useState<State>('connecting');

  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let missed = false;
    const refreshIfUp = async () => {
      missed = document.hidden;
      if (missed) return;
      if ((await serverUp()) && !gone) router.refresh();
    };
    const refresh = () => {
      if (pending) return; // already scheduled: coalesce bursts
      pending = setTimeout(() => {
        pending = undefined;
        void refreshIfUp();
      }, DEBOUNCE_MS);
    };
    const es = new EventSource('/api/live');
    es.onopen = () => {
      setState((prev) => {
        if (prev === 'retry') refresh(); // catch up after a drop
        return 'live';
      });
    };
    es.onerror = () => setState(es.readyState === EventSource.CLOSED ? 'closed' : 'retry');
    es.addEventListener('events', (m) => {
      refresh();
      try {
        const activity = (JSON.parse(m.data) as { activity?: ActivityPing[] } | null)?.activity;
        if (activity?.length) window.dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: activity }));
      } catch {
        // Not JSON: refresh only.
      }
    });
    es.addEventListener('snapshots', refresh);
    const poll = setInterval(() => void refreshIfUp(), POLL_MS);
    const shown = () => {
      if (missed && !document.hidden) void refreshIfUp();
    };
    document.addEventListener('visibilitychange', shown);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', shown);
      es.close();
      clearInterval(poll);
      if (pending) clearTimeout(pending);
    };
  }, [router]);

  if (state === 'closed') {
    return (
      <p role="alert" className="num flex items-center gap-2 text-xs text-warn">
        <span aria-hidden="true" className="h-[9px] w-[9px] flex-none bg-warn" />
        {t.top.liveClosed}
      </p>
    );
  }
  const live = state === 'live';
  return (
    <p role="status" className="num flex items-center gap-2 text-xs text-muted">
      <span aria-hidden="true" className={`h-[9px] w-[9px] flex-none ${live ? 'bg-good' : 'bg-warn'}`} />
      {live ? t.top.live : t.top.reconnecting}
    </p>
  );
}
