'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { orderTtlMs } from '@/lib/announce-shared';
import type { GameBan } from '@/lib/game-bans';
import type { ModerationOrder, ServerModeration } from '@/lib/moderation';
import { DURATIONS, MODERATION_ACTIONS, type ModerationAction, REASON_MAX, TIMED_ACTIONS } from '@/lib/moderation-shared';
import type { AccessBan } from '@/lib/queries/access';
import { control, GameBanForm } from './GameBans';
import { useT } from './LangProvider';
import { Panel } from './Panel';

/**
 * Where the player stands on each server (as the server last reported it) and in the whole game, the orders sent from here,
 * and the form: ban, unban, kick, chat or voice mute, unmute, on the servers picked.
 */
export function PlayerModeration({ steamId, name, servers, orders, gameBan, canGameBan = false, nowMs }: {
  steamId: string; name: string; servers: ServerModeration[]; orders: ModerationOrder[]; gameBan: GameBan | null | undefined; canGameBan?: boolean; nowMs: number;
}) {
  const t = useT();
  const m = t.mod;
  const router = useRouter();
  const ready = servers.filter((s) => !s.blocker);
  const [action, setAction] = useState<ModerationAction>('mute');
  const [picked, setPicked] = useState<number[]>(() => {
    const here = ready.filter((s) => s.online).map((s) => s.server);
    return here.length ? here : ready.map((s) => s.server);
  });
  const [minutes, setMinutes] = useState<number>(60);
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const timed = TIMED_ACTIONS.includes(action);
  const targets = picked.filter((id) => ready.some((s) => s.server === id && (action !== 'kick' || s.online)));
  const canSend = !busy && targets.length > 0 && (!timed || reason.trim().length > 0);
  const nameOf = (id: number) => `#${id}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSend) return;
    if (!window.confirm(m.confirm(m.actions[action], name, targets.map(nameOf).join(', ')))) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/moderation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, steamId, servers: targets, ...(timed ? { minutes } : {}), reason }),
      });
      if (res.ok) {
        setReason('');
        setStatus({ ok: true, msg: m.sent });
        router.refresh();
      } else {
        setStatus({ ok: false, msg: res.status === 409 ? m.notReady : t.send.refused });
      }
    } catch {
      setStatus({ ok: false, msg: t.send.network });
    } finally {
      setBusy(false);
    }
  }

  // « 60 griefing » → « 1 h · griefing »
  const orderText = (o: ModerationOrder) => {
    if (!TIMED_ACTIONS.includes(o.kind)) return o.text;
    const [mins, ...words] = o.text.split(' ');
    return `${t.duration(Number(mins) * 60)} · ${words.join(' ')}`;
  };
  const detail = (b: AccessBan) => [b.reason, b.by ? t.admin.by(b.by) : null].filter(Boolean).join(' · ');
  const state = (s: ServerModeration) => {
    const rows = [
      s.ban ? { key: 'ban', text: m.banned(t.dateTime(s.ban.until)), sub: detail(s.ban), warn: true } : null,
      s.chatMute ? { key: 'chat', text: m.chatMuted(t.dateTime(s.chatMute.until)), sub: detail(s.chatMute), warn: true } : null,
      s.voiceMute ? { key: 'voice', text: m.voiceMuted(t.dateTime(s.voiceMute.until)), sub: detail(s.voiceMute), warn: true } : null,
    ].filter((r) => r !== null);
    if (rows.length) return rows;
    return [{ key: 'none', text: s.reported ? m.clear : m.notReported, sub: '', warn: false }];
  };

  return (
    <Panel id="player-moderation-title" title={m.title} icon="admin" className="lg:col-span-2">
      <p className={`text-sm ${gameBan ? 'font-bold text-warn' : 'text-muted'}`}>
        {gameBan === undefined
          ? m.gameBanUnknown
          : gameBan === null
            ? m.gameBanNone
            : m.gameBan(gameBan.until === null ? null : t.dateTime(gameBan.until), gameBan.reason)}
      </p>
      {canGameBan ? (
        <details open={!!gameBan}>
          <summary className="flex min-h-11 cursor-pointer items-center font-bold text-sm">{m.gameBans.title}</summary>
          <GameBanForm player={{ steamId, name, banned: !!gameBan }} />
        </details>
      ) : null}

      <div role="region" aria-label={m.statesTable} tabIndex={0} className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-left text-base">
          <caption className="sr-only">{m.statesCaption(name)}</caption>
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th scope="col" className="py-2 pr-3 font-bold">{t.player.cols.server}</th>
              <th scope="col" className="py-2 pr-3 font-bold">{m.state}</th>
              <th scope="col" className="py-2 font-bold">{m.commands}</th>
            </tr>
          </thead>
          <tbody>
            {servers.map((s) => (
              <tr key={s.server} className="border-t border-line align-top">
                <th scope="row" className="py-2 pr-3 text-left font-normal">
                  <span className="num">#{s.server}</span> <span className="text-sm text-muted">{s.name}</span>
                  {s.online ? <span className="ml-2 text-sm text-good">{t.common.online}</span> : null}
                </th>
                <td className="py-2 pr-3">
                  {state(s).map((r) => (
                    <p key={r.key} className={r.warn ? 'font-bold text-warn' : 'text-muted'}>
                      {r.text}
                      {r.sub ? <span className="block text-sm font-normal text-muted">{r.sub}</span> : null}
                    </p>
                  ))}
                </td>
                <td className="py-2 text-sm text-muted">{s.blocker === 'game' ? m.needGame : s.blocker === 'agent' ? m.needAgent : m.ready}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {ready.length === 0 ? (
        <p className="text-sm text-muted">{m.noneReady}</p>
      ) : (
        <form onSubmit={submit} className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] md:items-end">
          <div className="flex flex-col gap-1">
            <label htmlFor="mod-action" className="font-bold text-sm text-muted">{m.action}</label>
            <select id="mod-action" className={control} value={action} onChange={(e) => setAction(e.target.value as ModerationAction)}>
              {MODERATION_ACTIONS.map((a) => <option key={a} value={a}>{m.actions[a]}</option>)}
            </select>
          </div>
          {timed ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="mod-duration" className="font-bold text-sm text-muted">{m.duration}</label>
              <select id="mod-duration" className={control} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                {DURATIONS.map((d) => <option key={d} value={d}>{t.duration(d * 60)}</option>)}
              </select>
            </div>
          ) : null}
          {action !== 'unban' && action !== 'unmute' ? (
            <div className="flex flex-col gap-1 md:col-span-2">
              <label htmlFor="mod-reason" className="font-bold text-sm text-muted">{timed ? m.reason : m.reasonOptional}</label>
              <input
                id="mod-reason"
                className={control}
                value={reason}
                maxLength={REASON_MAX}
                required={timed}
                onChange={(e) => setReason(e.target.value)}
                autoComplete="off"
              />
            </div>
          ) : null}
          <fieldset className="flex flex-col gap-1 md:col-span-full">
            <legend className="font-bold text-sm text-muted">{m.servers}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {ready.map((s) => {
                const off = action === 'kick' && !s.online;
                return (
                  <label key={s.server} className={`flex min-h-10 items-center gap-2 ${off ? 'text-muted' : ''}`}>
                    <input
                      type="checkbox"
                      className="size-5 accent-accent-strong"
                      checked={picked.includes(s.server) && !off}
                      disabled={off}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.server] : p.filter((x) => x !== s.server)))}
                    />
                    <span className="num">#{s.server}</span>
                    {s.online ? <span className="text-sm text-good">{t.common.online}</span> : null}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <button
            type="submit"
            disabled={!canSend}
            className="key min-h-11 bg-accent-strong px-5 font-bold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
          >
            {m.actions[action]}
          </button>
          <p role="status" className={`text-sm md:col-span-full ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>
            {status?.msg ?? (action === 'kick' ? m.kickHint : m.hint)}
          </p>
        </form>
      )}

      {orders.length ? (
        <section aria-label={m.orders}>
          <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{m.orders}</h3>
          <ol className="text-sm">
            {orders.map((o) => (
              <li key={o.id} className="flex flex-wrap gap-x-3 border-t border-line py-1.5">
                <time dateTime={new Date(o.createdAt).toISOString()} className="num text-xs text-muted">{t.shortDateTime(o.createdAt)}</time>
                <span className="num text-xs text-muted">#{o.server}</span>
                <span className="font-bold">{m.actions[o.kind]}</span>
                {o.text ? <span className="break-words">{orderText(o)}</span> : null}
                {o.actor ? <span className="break-all text-xs text-muted">{o.actor}</span> : null}
                <span className="text-muted">
                  {o.deliveredAt ? m.delivered(t.shortDateTime(o.deliveredAt)) : nowMs - o.createdAt > orderTtlMs(o.kind) ? m.expired : m.pending}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </Panel>
  );
}
