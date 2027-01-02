'use client';

import { useState } from 'react';
import { REASON_MAX } from '@/lib/moderation-shared';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';

const button = 'min-h-9 border border-muted px-3 text-[13px] font-bold text-text hover:bg-line active:brightness-85 disabled:opacity-50';

/**
 * A button that opens a line to write why a player is or was unbanned, for the staff alone: `question` above it, `submit` sends it,
 * Escape or « Cancel » sends nothing. `onSend` answers whether it was taken: refused, the line stays open with its words.
 */
export function ReasonForm({ label, ariaLabel, question, submit, initial = '', busy, spins, onSend }: {
  label: string; ariaLabel?: string; question?: string; submit: string; initial?: string; busy: boolean; spins: boolean;
  onSend: (reason: string) => Promise<boolean>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(initial);
  if (!open) {
    return (
      <button data-admin type="button" disabled={busy} className={button} aria-label={ariaLabel} onClick={() => { setReason(initial); setOpen(true); }}>
        <BusyLabel busy={spins}>{label}</BusyLabel>
      </button>
    );
  }
  return (
    <form
      data-admin className="flex w-full min-w-0 flex-col gap-2 border-l-4 border-accent-bright bg-bar/40 p-3 text-left text-sm text-text"
      onSubmit={async (e) => { e.preventDefault(); if (!busy && await onSend(reason.trim())) setOpen(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
    >
      {question ? <p className="break-words">{question}</p> : null}
      <label className="flex flex-col gap-1 text-sm font-bold text-muted">
        {t.bans.unbanReason}
        <input
          autoFocus value={reason} maxLength={REASON_MAX} disabled={busy} autoComplete="off" onChange={(e) => setReason(e.target.value)}
          className="min-h-11 w-full border border-muted bg-bar px-3 text-base font-normal text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
        />
      </label>
      <span className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={button}><BusyLabel busy={spins}>{submit}</BusyLabel></button>
        <button type="button" disabled={busy} className={button} onClick={() => setOpen(false)}>{t.bans.cancel}</button>
      </span>
    </form>
  );
}
