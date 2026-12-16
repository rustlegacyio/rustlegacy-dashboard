'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { GameBan } from '@/lib/game-bans';
import { DURATIONS, REASON_MAX, steamIdIn } from '@/lib/moderation-shared';
import { useT } from './LangProvider';

export const control =
  'min-h-11 w-full border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';
const unbanButton = 'min-h-11 border border-muted px-4 text-sm font-bold text-text hover:bg-line disabled:opacity-50';

/** Sends one order to /api/game-bans and refreshes the page, whose list is then the site's reply. */
function useGameBanOrder() {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const send = async (body: object, done: string): Promise<boolean> => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/game-bans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      setStatus(res.ok ? { ok: true, msg: done } : { ok: false, msg: t.mod.gameBans.failed });
      router.refresh();
      return res.ok;
    } catch {
      setStatus({ ok: false, msg: t.send.network });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { send, busy, status };
}

function Status({ status }: { status: { ok: boolean; msg: string } | null }) {
  return <p role="status" className={`text-sm md:col-span-full ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg}</p>;
}

/** Ban from the whole game: for `player` (their page), or for the SteamID typed. No duration is preset: a ban is never longer than meant. */
export function GameBanForm({ player }: { player?: { steamId: string; name: string; banned: boolean } }) {
  const t = useT();
  const g = t.mod.gameBans;
  const { send, busy, status } = useGameBanOrder();
  const [typed, setTyped] = useState('');
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const steamId = player?.steamId ?? steamIdIn(typed);
  const who = player ? `${player.name} (${player.steamId})` : steamId ?? '';
  const badId = !player && typed.trim() !== '' && !steamId;

  async function ban(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !steamId || minutes === '') return;
    const duration = minutes === '0' ? g.permanent : t.duration(Number(minutes) * 60);
    if (!window.confirm(g.confirmBan(who, duration))) return;
    if (await send({ action: 'ban', steamId, minutes: Number(minutes), reason }, g.banned(who))) {
      setTyped('');
      setMinutes('');
      setReason('');
    }
  }
  const unban = () => {
    if (steamId && window.confirm(g.confirmUnban(who))) void send({ action: 'unban', steamId }, g.unbanned(who));
  };

  return (
    <form onSubmit={ban} className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] md:items-end">
      {player ? null : (
        <div className="flex flex-col gap-1">
          <label htmlFor="game-ban-id" className="font-bold text-sm text-muted">{g.steamId}</label>
          <input
            id="game-ban-id" className={control} value={typed} onChange={(e) => setTyped(e.target.value)} required autoComplete="off"
            aria-invalid={badId} aria-describedby={badId ? 'game-ban-id-error' : undefined}
          />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor="game-ban-duration" className="font-bold text-sm text-muted">{t.mod.duration}</label>
        <select id="game-ban-duration" className={control} value={minutes} onChange={(e) => setMinutes(e.target.value)} required>
          <option value="" disabled>{g.choose}</option>
          {DURATIONS.map((d) => <option key={d} value={d}>{t.duration(d * 60)}</option>)}
          <option value="0">{g.permanent}</option>
        </select>
      </div>
      <div className="flex flex-col gap-1 md:col-span-2">
        <label htmlFor="game-ban-reason" className="font-bold text-sm text-muted">{g.reason}</label>
        <input id="game-ban-reason" className={control} value={reason} maxLength={REASON_MAX} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
      </div>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy || !steamId || minutes === ''}
          className="key min-h-11 bg-accent-strong px-5 font-bold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
        >
          {t.mod.actions.ban}
        </button>
        {player?.banned ? <button type="button" onClick={unban} disabled={busy} className={unbanButton}>{t.mod.actions.unban}</button> : null}
      </div>
      {badId ? <p id="game-ban-id-error" className="text-sm text-warn md:col-span-full">{g.badSteamId}</p> : null}
      <Status status={status} />
    </form>
  );
}

/** Players page, official dashboard only: ban any SteamID, seen on our servers or not, and the bans running. `bans` undefined: list unreadable. */
export function GameBansPanel({ bans }: { bans: ({ steamId: string; name: string | null } & GameBan)[] | undefined }) {
  const t = useT();
  const g = t.mod.gameBans;
  const { send, busy, status } = useGameBanOrder();
  return (
    <details className="bg-panel px-5 py-2">
      <summary className="min-h-11 cursor-pointer py-2.5 font-bold">
        {g.title} <span className="num ml-2 text-xs font-normal text-muted">{bans ? g.count(bans.length) : null}</span>
      </summary>
      <div className="flex flex-col gap-3 pb-3">
        <GameBanForm />
        {bans ? null : <p className="text-sm text-warn">{t.mod.gameBanUnknown}</p>}
        {bans?.length ? (
          <ul aria-label={g.title}>
            {bans.map((b) => {
              const who = b.name ? `${b.name} (${b.steamId})` : b.steamId;
              return (
                <li key={b.steamId} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-2">
                  {b.name ? <Link href={`/players/${b.steamId}`} className="font-bold underline decoration-line underline-offset-2 hover:decoration-text">{b.name}</Link> : null}
                  <span className="num text-sm text-muted">{b.steamId}</span>
                  <span className="text-sm font-bold text-warn">{g.until(b.until === null ? null : t.dateTime(b.until))}</span>
                  {b.reason ? <span className="break-words text-sm">{b.reason}</span> : null}
                  <button
                    type="button" disabled={busy} className={`${unbanButton} ml-auto`} aria-label={`${t.mod.actions.unban} ${who}`}
                    onClick={() => { if (window.confirm(g.confirmUnban(who))) void send({ action: 'unban', steamId: b.steamId }, g.unbanned(who)); }}
                  >
                    {t.mod.actions.unban}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <Status status={status} />
      </div>
    </details>
  );
}
