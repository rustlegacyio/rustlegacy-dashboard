'use client';

import Link from './HoverLink';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { steamIdIn } from '@/lib/moderation-shared';
import { control, keyButton, smallButton, type Status, useModeration } from './BanForm';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';

/** Limited Steam accounts let into the official servers: one by SteamID or profile link, seen here or not, and the list with « Stop ». */
export function LetInPanel({ rows }: { rows: { steamId: string; name: string | null }[] | undefined }) {
  const t = useT();
  const m = t.mod;
  const router = useRouter();
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const { send, busy, spins } = useModeration();
  const steamId = steamIdIn(typed);
  const bad = typed.trim() !== '' && !steamId;

  async function order(id: string, on: boolean, question: string) {
    if (!window.confirm(question)) return;
    setStatus(null);
    const r = await send({ action: 'letin', steamId: id, on }, on ? '' : id);
    setStatus(r.status === 200 ? { ok: true, msg: m.sent } : { ok: false, msg: r.status === 502 ? t.bans.failedSite : r.status === 0 ? t.send.network : t.send.refused });
    if (r.status === 200) { setTyped(''); router.refresh(); }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{m.letInHelp}</p>
      <form data-admin className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (steamId) void order(steamId, true, m.confirmLetIn(steamId)); }}>
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1 md:max-w-md">
          <label htmlFor="letin-id" className="text-sm font-bold text-muted">{t.roles.steamId}</label>
          <input id="letin-id" className={control} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-invalid={bad} />
        </div>
        <button type="submit" disabled={busy || !steamId} className={keyButton}><BusyLabel busy={spins()}>{m.letInButton}</BusyLabel></button>
        {bad ? <p className="basis-full text-sm text-warn">{t.bans.badSteamId}</p> : null}
      </form>
      {rows === undefined ? <p className="text-sm text-warn">{m.letInUnknown}</p> : rows.length === 0 ? <p className="text-sm text-muted">{m.letInNone}</p> : (
        <ul className="flex flex-col gap-1">
          {rows.map((r) => (
            <li key={r.steamId} className="flex flex-wrap items-center gap-3 border-t border-line py-1">
              <Link href={`/players/${r.steamId}`} className="font-bold hover:underline">{r.name ?? r.steamId}</Link>
              <span className="num text-sm text-muted">{r.steamId}</span>
              <button data-admin type="button" disabled={busy} className={`${smallButton} ml-auto`} onClick={() => void order(r.steamId, false, m.confirmLetInRemove(r.name ?? r.steamId))}><BusyLabel busy={spins(r.steamId)}>{m.letInRemove}</BusyLabel></button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className={`text-sm ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? ''}</p>
    </div>
  );
}
