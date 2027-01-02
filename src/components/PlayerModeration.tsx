'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Sanction } from '@/lib/bans';
import type { GameBan } from '@/lib/game-bans';
import type { ServerModeration } from '@/lib/moderation';
import { DURATIONS, FOR_GOOD_MS, REASON_MAX } from '@/lib/moderation-shared';
import type { AccessBan } from '@/lib/queries/access';
import { type BanEvidence, BanForm, control, keyButton, smallButton, type Status, useModeration } from './BanForm';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';
import { LinkedText } from './LinkedText';
import { Panel } from './Panel';
import { ReasonForm } from './ReasonForm';
import { useServerName } from './ServerName';

/** The other sanctions the form below the ban sends; unban and unmute are buttons on the state of each server. */
const OTHER_ACTIONS = ['kick', 'mute', 'voicemute'] as const;
type OtherAction = (typeof OTHER_ACTIONS)[number];

/** A permanent server ban has a technical end a century away; an old ban has no start, so the time left decides. */
const forGood = (ban: AccessBan) => ban.until - (ban.at ?? Date.now()) > FOR_GOOD_MS;

/**
 * Where the player stands in the whole game and on each server (as the server last reported it), the ban form (open when the
 * page was reached from a « Ban » link), unban and unmute buttons, and kick or mute on the servers picked.
 */
export function PlayerModeration({ steamId, name, servers, gameBan, letIn, canGameBan = false, lastUnban = null, banOpen = false, evidence = null, defaultServer = null }: {
  steamId: string; name: string; servers: ServerModeration[]; gameBan: GameBan | null | undefined; letIn?: boolean; canGameBan?: boolean;
  /** The latest unban made from the dashboard: why they were let back in, still worth reading once banned again. */
  lastUnban?: Sanction | null;
  banOpen?: boolean; evidence?: BanEvidence | null; defaultServer?: number | null;
}) {
  const t = useT();
  const serverName = useServerName();
  const m = t.mod;
  const b = t.bans;
  const ready = servers.filter((s) => !s.blocker);
  const [open, setOpen] = useState(banOpen);
  const [action, setAction] = useState<OtherAction>('mute');
  const [picked, setPicked] = useState<number[]>(() => {
    const here = ready.filter((s) => s.online).map((s) => s.server);
    return here.length ? here : ready.map((s) => s.server);
  });
  const [minutes, setMinutes] = useState<number>(60);
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const { send, busy, spins } = useModeration();
  const router = useRouter();

  const timed = action !== 'kick';
  const targets = picked.filter((id) => ready.some((s) => s.server === id && (action !== 'kick' || s.online)));
  const canSend = !busy && targets.length > 0 && (!timed || reason.trim().length > 0);
  const failed = (code: number) => (code === 409 ? m.notReady : code === 502 ? b.failedSite : code === 0 ? t.send.network : t.send.refused);

  async function order(body: object, question: string | null, key = ''): Promise<boolean> {
    if (question !== null && !window.confirm(question)) return false;
    setStatus(null);
    const r = await send({ steamId, ...body }, key);
    setStatus(r.status === 200 ? { ok: true, msg: m.sent } : { ok: false, msg: failed(r.status) });
    if (r.status === 200 && (body as { action?: string }).action === 'letin') router.refresh();
    return r.status === 200;
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSend) return;
    const sent = await order({ action, servers: targets, ...(timed ? { minutes } : {}), reason }, m.confirm(m.actions[action], name, targets.map(serverName).join(', ')));
    if (sent) setReason(''); // refused or cancelled: the reason stays typed
  }

  const detail = (x: AccessBan) => [x.reason, x.by ? t.admin.by(x.by) : null].filter(Boolean).join(' · ');
  const lift = (label: string, body: object, question: string) => (
    <button data-admin type="button" disabled={busy} className={smallButton} onClick={() => void order(body, question, JSON.stringify(body))}><BusyLabel busy={spins(JSON.stringify(body))}>{label}</BusyLabel></button>
  );

  /** The unban buttons ask in the page, with a line for the reason. */
  const unban = (body: object, question: string) => (
    <ReasonForm label={b.unban} question={question} submit={b.unban} busy={busy} spins={spins(JSON.stringify(body))}
      onSend={(why) => order({ action: 'unban', ...body, reason: why }, null, JSON.stringify(body))} />
  );

  return (
    <Panel id="player-moderation-title" title={m.title} icon="admin" className="lg:col-span-2">
      <div className="flex flex-wrap items-center gap-3">
        <p className={`text-sm ${gameBan ? 'font-bold text-warn' : 'text-muted'}`}>
          {gameBan === undefined
            ? m.gameBanUnknown
            : gameBan === null
              ? m.gameBanNone
              : m.gameBan(gameBan.until === null ? null : t.dateTime(gameBan.until), gameBan.reason)}
        </p>
        {gameBan && canGameBan ? unban({ scope: 'game' }, b.confirmUnbanGame(name)) : null}
        {letIn ? <p className="text-sm text-muted">{m.letIn}</p> : null}
        {canGameBan && letIn !== undefined
          ? lift(letIn ? m.letInRemove : m.letInButton, { action: 'letin', on: !letIn }, letIn ? m.confirmLetInRemove(name) : m.confirmLetIn(name))
          : null}
        {open ? null : (
          <button data-admin type="button" className={`${keyButton} ml-auto`} onClick={() => setOpen(true)}>{b.open}</button>
        )}
      </div>

      {lastUnban ? (
        <p className="break-words text-sm">
          <span className="font-bold">{b.lastUnban(t.dateTime(lastUnban.createdAt), lastUnban.actor)}</span>
          <span className="text-muted"> · {lastUnban.scope === 'game' ? b.scopeGame : lastUnban.servers.map(serverName).join(', ')}</span>
          {lastUnban.reason ? <span className="block">{b.reasonText}{t.common.colon}{lastUnban.reason}</span> : null}
        </p>
      ) : null}

      {open ? (
        <BanForm
          steamId={steamId} name={name} evidence={evidence} defaultServer={defaultServer} canGameBan={canGameBan}
          servers={ready.map((s) => ({ server: s.server, name: s.name, online: s.online }))}
        />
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
            {servers.map((s) => {
              const rows = [
                s.ban ? { key: 'ban', text: m.banned(forGood(s.ban) ? '∞' : t.dateTime(s.ban.until)), sub: detail(s.ban), proof: s.ban.proof } : null,
                s.chatMute ? { key: 'chat', text: m.chatMuted(t.dateTime(s.chatMute.until)), sub: detail(s.chatMute), proof: undefined } : null,
                s.voiceMute ? { key: 'voice', text: m.voiceMuted(t.dateTime(s.voiceMute.until)), sub: detail(s.voiceMute), proof: undefined } : null,
              ].filter((r) => r !== null);
              return (
                <tr key={s.server} className="border-t border-line align-top">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">
                    <span>{s.name}</span>
                    {s.online ? <span className="ml-2 text-sm text-good">{t.common.online}</span> : null}
                  </th>
                  <td className="py-2 pr-3">
                    {rows.length ? rows.map((r) => (
                      <p key={r.key} className="font-bold text-warn">
                        {r.text}
                        {r.sub ? <span className="block text-sm font-normal text-muted">{r.sub}</span> : null}
                        {r.proof ? <span className="block break-words text-sm font-normal text-muted">{b.evidence}{t.common.colon}<LinkedText text={r.proof} /></span> : null}
                      </p>
                    )) : <p className="text-muted">{s.reported ? m.clear : m.notReported}</p>}
                  </td>
                  <td className="py-2 text-sm text-muted">
                    {s.blocker === 'game' ? m.needGame : s.blocker === 'agent' ? m.needAgent : (
                      <span className="flex flex-wrap gap-2">
                        {s.ban ? unban({ scope: 'server', servers: [s.server] }, b.confirmUnbanServers(name, s.name)) : null}
                        {s.chatMute || s.voiceMute ? lift(m.actions.unmute, { action: 'unmute', servers: [s.server] }, m.confirm(m.actions.unmute, name, s.name)) : null}
                        {rows.length ? null : m.ready}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {ready.length === 0 ? (
        <p className="text-sm text-muted">{m.noneReady}</p>
      ) : (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold">{m.other}</summary>
          <form data-admin onSubmit={submit} className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] md:items-end">
            <div className="flex flex-col gap-1">
              <label htmlFor="mod-action" className="font-bold text-sm text-muted">{m.action}</label>
              <select id="mod-action" className={control} value={action} onChange={(e) => setAction(e.target.value as OtherAction)}>
                {OTHER_ACTIONS.map((a) => <option key={a} value={a}>{m.actions[a]}</option>)}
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
            <div className="flex flex-col gap-1 md:col-span-2">
              <label htmlFor="mod-reason" className="font-bold text-sm text-muted">{timed ? m.reason : m.reasonOptional}</label>
              <input id="mod-reason" className={control} value={reason} maxLength={REASON_MAX} required={timed} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
            </div>
            <fieldset className="flex flex-col gap-1 md:col-span-full">
              <legend className="font-bold text-sm text-muted">{m.servers}</legend>
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                {ready.map((s) => {
                  const off = action === 'kick' && !s.online;
                  return (
                    <label key={s.server} className={`flex min-h-10 items-center gap-2 ${off ? 'text-muted' : ''}`}>
                      <input
                        type="checkbox" className="size-5 accent-accent-strong" checked={picked.includes(s.server) && !off} disabled={off}
                        onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.server] : p.filter((x) => x !== s.server)))}
                      />
                      <span>{s.name}</span>
                      {s.online ? <span className="text-sm text-good">{t.common.online}</span> : null}
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <button type="submit" disabled={!canSend} className={keyButton}><BusyLabel busy={spins()}>{m.actions[action]}</BusyLabel></button>
          </form>
        </details>
      )}
      <p role="status" className={`text-sm ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? (action === 'kick' ? m.kickHint : m.hint)}</p>
    </Panel>
  );
}
