'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { NOTE_MAX } from '@/lib/moderation-shared';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';

const button = 'min-h-9 border border-muted px-3 text-[13px] font-bold text-text hover:bg-line disabled:opacity-50';
/** Kept in English, like the game's button: every admin's screen shows it. */
const NOT_A_CHEAT = 'Not a cheat';

/**
 * Marks one feedback read or unread (stored server-side), then refreshes the page so the list and the counter follow.
 * With `ids`, marks them all read (`label` names the button). `report`: a report about a player, closed with a note for the other
 * admins if wanted, here and in the game's admin menu; `cheat` adds « Not a cheat ». The button pressed spins until the page
 * shows the new state, and nothing can be sent twice meanwhile.
 */
export function FeedbackReadButton({ id, ids, read, label, report = false, cheat = false }: {
  id?: number; ids?: number[]; read: boolean; label?: string; report?: boolean; cheat?: boolean;
}) {
  const router = useRouter();
  const t = useT();
  const [refreshing, startRefresh] = useTransition();
  const [sending, setSending] = useState<'toggle' | 'cheat' | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const out = useRef(false); // set at once: two clicks in one frame both read the old state
  const busy = sending !== null || refreshing;
  const last = useRef<'toggle' | 'cheat'>('toggle');

  async function send(which: 'toggle' | 'cheat') {
    if (out.current || refreshing) return;
    out.current = true;
    last.current = which;
    setSending(which);
    setFailed(false);
    const words = open ? note.trim() : ''; // a note dismissed with Escape is not sent
    const text = read ? '' : which === 'cheat' ? (words ? `${NOT_A_CHEAT}: ${words}` : NOT_A_CHEAT).slice(0, NOTE_MAX) : words;
    try {
      const res = await fetch('/api/feedback/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(ids ? { ids } : { id }), read: !read, ...(text ? { note: text } : {}) }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setNote('');
      setOpen(false);
      startRefresh(() => router.refresh());
    } catch {
      setFailed(true); // the note stays typed
    } finally {
      out.current = false;
      setSending(null);
    }
  }
  const spins = (which: 'toggle' | 'cheat') => busy && last.current === which;
  const noted = report && !read;

  return (
    <span data-admin className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      {failed ? <span role="alert" className="text-xs text-critical">{t.feedback.failed}</span> : null}
      {noted && open ? (
        <input
          autoFocus aria-label={t.feedback.note} placeholder={t.feedback.note} value={note} maxLength={NOTE_MAX} disabled={busy} autoComplete="off"
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send('toggle'); if (e.key === 'Escape') setOpen(false); }}
          className="min-h-9 w-72 max-w-full border border-muted bg-bar px-2 text-sm text-text focus-visible:outline-2 focus-visible:outline-accent-bright"
        />
      ) : null}
      {noted && !open ? <button type="button" onClick={() => setOpen(true)} disabled={busy} className={button}>{t.feedback.addNote}</button> : null}
      {noted && cheat ? <button type="button" onClick={() => void send('cheat')} disabled={busy} className={button}><BusyLabel busy={spins('cheat')}>{t.feedback.notACheat}</BusyLabel></button> : null}
      <button type="button" onClick={() => void send('toggle')} disabled={busy} className={button}>
        <BusyLabel busy={spins('toggle')}>{label ?? (report ? (read ? t.feedback.reopen : t.feedback.closeReport) : read ? t.feedback.markUnread : t.feedback.markRead)}</BusyLabel>
      </button>
    </span>
  );
}
