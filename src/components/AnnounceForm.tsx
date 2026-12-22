'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ANNOUNCE_MAX_CHARS } from '@/lib/announce-shared';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';

const control =
  'min-h-11 w-full border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';

/** Sends to the servers of the scope picked in the header (`label` names them). */
export function AnnounceForm({ servers, label }: { servers: number[]; label: string }) {
  const router = useRouter();
  const t = useT();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/announce', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, servers }),
      });
      if (res.ok) {
        setText('');
        setStatus({ ok: true, msg: t.send.queued });
        router.refresh();
      } else {
        setStatus({ ok: false, msg: t.send.refused });
      }
    } catch {
      setStatus({ ok: false, msg: t.send.network });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form data-admin onSubmit={submit} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <div className="flex flex-col gap-1">
        <label htmlFor="announce-text" className="font-bold text-sm text-muted">{t.send.message}</label>
        <input
          id="announce-text"
          className={control}
          value={text}
          maxLength={ANNOUNCE_MAX_CHARS}
          onChange={(e) => setText(e.target.value)}
          placeholder={t.send.announcePlaceholder}
          autoComplete="off"
        />
      </div>
      <button
        type="submit"
        disabled={busy || !text.trim() || servers.length === 0}
        className="key min-h-11 bg-accent-strong px-5 font-bold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
      >
        <BusyLabel busy={busy}>{t.send.send}</BusyLabel>
      </button>
      <p role="status" className={`text-sm sm:col-span-2 ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>
        {status?.msg ?? t.send.announceHint(`${text.length}/${ANNOUNCE_MAX_CHARS}`, label)}
      </p>
    </form>
  );
}
