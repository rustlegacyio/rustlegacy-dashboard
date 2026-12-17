'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Notice } from '@/lib/game-bans';
import { NOTICE_MAX_CHARS } from '@/lib/notice-shared';
import { control, keyButton, smallButton, type Status } from './BanForm';
import { useT } from './LangProvider';

/** The maintenance notice of the game's main menu: what players see now, when the servers come back (the admin's clock) and a word in English. */
export function NoticeForm({ notice }: { notice: Notice | null | undefined }) {
  const router = useRouter();
  const t = useT();
  const n = t.notice;
  const [back, setBack] = useState('');
  const [text, setText] = useState(notice?.text ?? '');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  async function send(until: number, done: string) {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/notice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ until, text }) });
      if (res.ok) router.refresh();
      setStatus(res.ok ? { ok: true, msg: done } : { ok: false, msg: res.status === 400 ? n.badTime : res.status === 502 ? n.failedSite : t.send.refused });
    } catch {
      setStatus({ ok: false, msg: t.send.network });
    } finally {
      setBusy(false);
    }
  }

  function publish(e: React.FormEvent) {
    e.preventDefault();
    const until = new Date(back).getTime();
    if (busy || Number.isNaN(until) || !window.confirm(n.confirm)) return;
    void send(until, n.published);
  }

  return (
    <form onSubmit={publish} className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-end">
      <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-3">
        <p className={notice === undefined ? 'text-warn' : notice ? 'font-bold' : 'text-muted'}>
          {notice === undefined ? n.unknown : notice ? `${n.live(t.dateTime(notice.until))}${notice.text ? ` · ${notice.text}` : ''}` : n.none}
        </p>
        {notice ? <button type="button" disabled={busy} className={smallButton} onClick={() => void send(0, n.removed)}>{n.remove}</button> : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="notice-back" className="text-sm font-bold text-muted">{n.back}</label>
        <input id="notice-back" type="datetime-local" className={control} value={back} onChange={(e) => setBack(e.target.value)} required />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="notice-text" className="text-sm font-bold text-muted">{n.text}</label>
        <input id="notice-text" className={control} value={text} maxLength={NOTICE_MAX_CHARS} onChange={(e) => setText(e.target.value)} placeholder="We are installing the new anti-cheat" autoComplete="off" />
      </div>
      <button type="submit" disabled={busy || !back} className={keyButton}>{n.publish}</button>
      <p role="status" className={`text-sm sm:col-span-3 ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? n.hint}</p>
    </form>
  );
}
