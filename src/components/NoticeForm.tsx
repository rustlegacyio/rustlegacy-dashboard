'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Notice } from '@/lib/game-bans';
import { NOTICE_MAX_CHARS } from '@/lib/notice-shared';
import { control, keyButton, smallButton, type Status } from './BanForm';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';

/**
 * The maintenance notice of the game's main menu: what players see now, which servers are down (all ticked: every official one),
 * when they come back (the admin's clock) and a word in English.
 */
export function NoticeForm({ notice, servers }: { notice: Notice | null | undefined; servers: { id: number; name: string }[] }) {
  const router = useRouter();
  const t = useT();
  const n = t.notice;
  const [back, setBack] = useState('');
  const [text, setText] = useState(notice?.text ?? '');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  // Starts from the live notice, like the text: publishing it again must not widen it to every server.
  const [down, setDown] = useState<Set<number>>(() => new Set(servers.filter((s) => !notice?.servers?.length || notice.servers.includes(s.name)).map((s) => s.id)));
  const some = down.size < servers.length;

  async function send(until: number, done: string) {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/notice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ until, text, ...(until !== 0 && some ? { servers: [...down] } : {}) }) });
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
    if (busy || Number.isNaN(until) || down.size === 0 || !window.confirm(n.confirm)) return;
    void send(until, n.published);
  }

  return (
    <form data-admin onSubmit={publish} className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-end">
      <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-3">
        <p className={notice === undefined ? 'text-warn' : notice ? 'font-bold' : 'text-muted'}>
          {notice === undefined ? n.unknown : notice ? `${n.live(t.dateTime(notice.until))}${notice.servers ? ` · ${n.down}${notice.servers.join(', ')}` : ''}${notice.text ? ` · ${notice.text}` : ''}` : n.none}
        </p>
        {notice ? <button type="button" disabled={busy} className={smallButton} onClick={() => void send(0, n.removed)}>{n.remove}</button> : null}
      </div>
      <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm sm:col-span-3">
        <legend className="mb-1 font-bold text-muted">{n.which}{some ? '' : ` · ${n.allServers}`}</legend>
        {servers.map((s) => (
          <label key={s.id} className="flex min-h-9 items-center gap-2">
            <input type="checkbox" checked={down.has(s.id)} onChange={(e) => setDown((d) => {
              const next = new Set(d);
              if (e.target.checked) next.add(s.id); else next.delete(s.id);
              return next;
            })} />
            {s.name}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-1">
        <label htmlFor="notice-back" className="text-sm font-bold text-muted">{n.back}</label>
        <input id="notice-back" type="datetime-local" className={control} value={back} onChange={(e) => setBack(e.target.value)} required />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="notice-text" className="text-sm font-bold text-muted">{n.text}</label>
        <input id="notice-text" className={control} value={text} maxLength={NOTICE_MAX_CHARS} onChange={(e) => setText(e.target.value)} placeholder="We are installing the new anti-cheat" autoComplete="off" />
      </div>
      <button type="submit" disabled={busy || !back || down.size === 0} className={keyButton}><BusyLabel busy={busy}>{n.publish}</BusyLabel></button>
      <p role="status" className={`text-sm sm:col-span-3 ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? n.hint}</p>
    </form>
  );
}
