'use client';

import Link from './HoverLink';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import {
  BAN_DURATIONS, BAN_REASONS, type BanScope, banPreset, type EvidenceKind, MAX_MINUTES, REASON_MAX,
} from '@/lib/moderation-shared';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';
import { segClass, segGroup } from './tab-class';
import { useServerName } from './ServerName';

export const control =
  'min-h-11 w-full border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';
export const smallButton = 'min-h-9 border border-muted px-3 text-[13px] font-bold text-text hover:bg-line active:brightness-85 disabled:opacity-50';
export const keyButton =
  'key min-h-11 bg-accent-strong px-5 font-bold text-white active:brightness-85 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';

export type Status = { ok: boolean; msg: string } | null;

/**
 * One POST to /api/moderation (the only moderation route), then a refresh of the page so it shows the new state. `busy` until then;
 * `spins(key)`: for the button that sent it (BusyLabel). One order at a time: another meanwhile answers -1 and sends nothing.
 */
export function useModeration() {
  const router = useRouter();
  const [sending, setSending] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const last = useRef('');
  const out = useRef(false); // set at once: two clicks in one frame both read the old state
  const busy = sending !== null || refreshing;
  const send = async (body: object, key = ''): Promise<{ status: number; data: { servers?: number[] } | null }> => {
    if (out.current) return { status: -1, data: null };
    out.current = true;
    last.current = key;
    setSending(key);
    try {
      const res = await fetch('/api/moderation', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => null);
      if (res.ok) startRefresh(() => router.refresh());
      return { status: res.status, data };
    } catch {
      return { status: 0, data: null };
    } finally {
      out.current = false;
      setSending(null);
    }
  };
  return { send, busy, spins: (key = '') => busy && last.current === key };
}

export type BanEvidence = { kind: EvidenceKind; from: string; server: number | null; ts: number; text: string; href: string; closesReport: boolean };
export type BanServer = { server: number; name: string; online: boolean };

/**
 * The one ban form, the same from every page: opened on the player, filled from where it was opened (the report, chat line or
 * log line, shown as evidence and kept with the ban), with « this server » or « the whole game », ready durations and reasons.
 * The whole game is only offered on the official dashboard (`canGameBan`).
 */
export function BanForm({ steamId, name, servers, evidence, defaultServer, canGameBan, onDone }: {
  steamId: string; name: string | null; servers: BanServer[]; evidence: BanEvidence | null; defaultServer: number | null;
  canGameBan: boolean; onDone?: () => void;
}) {
  const t = useT();
  const serverName = useServerName();
  const b = t.bans;
  const preset = banPreset(evidence?.kind ?? null);
  const [scope, setScope] = useState<BanScope>(preset.scope === 'game' && canGameBan ? 'game' : servers.length ? 'server' : 'game');
  const [server, setServer] = useState<number>(defaultServer ?? servers[0]?.server ?? 0);
  const [minutes, setMinutes] = useState<number>(preset.minutes);
  const [reason, setReason] = useState(preset.reason);
  const [status, setStatus] = useState<Status>(null);
  const { send, busy, spins } = useModeration();

  // on one server, « permanent » is the game's longest ban
  const serverMinutes = (m: number) => (m === 0 ? MAX_MINUTES : m);
  const durationLabel = (m: number) => (m === 0 ? (scope === 'game' ? b.permanent : t.duration(MAX_MINUTES * 60)) : t.duration(m * 60));
  const who = name ? `${name} (${steamId})` : steamId;
  const where = scope === 'game' ? b.scopeGame : serverName(server);
  const canSend = !busy && reason.trim() !== '' && (scope === 'game' ? canGameBan : servers.some((s) => s.server === server));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSend || !window.confirm(b.confirm(who, where, durationLabel(minutes), reason.trim()))) return;
    setStatus(null);
    const r = await send({
      action: 'ban', steamId, scope, minutes: scope === 'game' ? minutes : serverMinutes(minutes), reason,
      ...(scope === 'server' ? { servers: [server] } : {}), ...(evidence ? { from: evidence.from } : {}),
    });
    if (r.status === 200) {
      setStatus({ ok: true, msg: scope === 'game' ? b.doneGame(r.data?.servers?.length ?? 0) : b.doneServer });
      onDone?.();
    } else {
      setStatus({ ok: false, msg: r.status === 502 ? b.failedSite : r.status === 409 ? b.failedServer : r.status === 0 ? t.send.network : t.send.refused });
    }
  }

  const radio = 'flex min-h-11 cursor-pointer items-start gap-2 border border-line bg-bar px-3 py-2.5 has-[:checked]:border-accent-bright';
  return (
    <form data-admin id="ban" onSubmit={submit} aria-labelledby="ban-title" className="flex scroll-mt-4 flex-col gap-4 border-l-4 border-accent-bright bg-bar/40 p-4">
      <h3 id="ban-title" className="text-lg font-bold">
        {b.title(name ?? steamId)} <span className="num text-xs font-normal text-muted">{steamId}</span>
      </h3>

      {evidence ? (
        <div className="flex flex-col gap-1 border border-line bg-bar px-3 py-2 text-sm">
          <p className="flex flex-wrap gap-x-3 text-muted">
            <span className="font-bold text-text">{b.evidence}{t.common.colon}{b.kinds[evidence.kind]}</span>
            {evidence.server ? <span>{serverName(evidence.server)}</span> : null}
            <time className="num" dateTime={new Date(evidence.ts).toISOString()}>{t.shortDateTime(evidence.ts)}</time>
            <Link href={evidence.href} className="underline underline-offset-2 hover:text-text">{b.see}</Link>
          </p>
          <p className="whitespace-pre-wrap break-words">{evidence.text}</p>
          {evidence.closesReport ? <p className="text-xs text-muted">{b.closesReport}</p> : null}
        </div>
      ) : null}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-bold text-muted">{b.scope}</legend>
        <div className="grid gap-2 md:grid-cols-2">
          <label className={radio}>
            <input type="radio" name="ban-scope" className="mt-1 size-4 accent-accent-strong" checked={scope === 'server'} disabled={!servers.length} onChange={() => setScope('server')} />
            <span className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="font-bold">{b.scopeServer}</span>
              {servers.length ? (
                <select aria-label={b.serverPick} className={control} value={server} onChange={(e) => { setServer(Number(e.target.value)); setScope('server'); }}>
                  {servers.map((s) => <option key={s.server} value={s.server}>{s.name}{s.online ? ` · ${t.common.online}` : ''}</option>)}
                </select>
              ) : <span className="text-sm text-muted">{b.noServer}</span>}
            </span>
          </label>
          {canGameBan ? (
            <label className={radio}>
              <input type="radio" name="ban-scope" className="mt-1 size-4 accent-accent-strong" checked={scope === 'game'} onChange={() => setScope('game')} />
              <span className="flex flex-col gap-1">
                <span className="font-bold">{b.scopeGame}</span>
                <span className="text-sm text-muted">{b.scopeGameHint}</span>
              </span>
            </label>
          ) : null}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-1.5 text-sm font-bold text-muted">{b.duration}</legend>
        <div className={segGroup}>
          {BAN_DURATIONS.map((m) => (
            <label key={m} className={`${segClass(minutes === m)} cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-bright`}>
              <input type="radio" name="ban-minutes" className="sr-only" checked={minutes === m} onChange={() => setMinutes(m)} />
              {durationLabel(m)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-bold text-muted">{b.reason}</legend>
        <div className="flex flex-wrap gap-1.5">
          {BAN_REASONS.map((r) => (
            <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={segClass(reason === r) + ' border border-line'}>{r}</button>
          ))}
        </div>
        <input aria-label={b.reasonText} className={control} value={reason} maxLength={REASON_MAX} onChange={(e) => setReason(e.target.value)} required autoComplete="off" />
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={!canSend} className={keyButton}><BusyLabel busy={spins()}>{b.submit(where)}</BusyLabel></button>
        <p role="status" className={`text-sm ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? (scope === 'game' ? b.gameHint : b.serverHint)}</p>
      </div>
    </form>
  );
}
