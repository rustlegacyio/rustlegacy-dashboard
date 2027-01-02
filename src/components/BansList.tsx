'use client';

import Link from './HoverLink';
import { isBlankName } from '@/lib/player-name';
import { useState } from 'react';
import { looseIncludes } from '@/lib/search-key';
import type { BanRow } from '@/lib/bans';
import { control, type Status, useModeration } from './BanForm';
import { EmptyState } from './EmptyState';
import { useT } from './LangProvider';
import { LinkedText } from './LinkedText';
import { ReasonForm } from './ReasonForm';
import { TeamMark } from './TeamMark';
import type { Team } from '@/lib/teams';
import { useServerName } from './ServerName';

/** The same ban on several servers (a whole-game ban's orders, the same admin's) on one line: same end (to the hour), reason, author, proof; the first start. */
function fold(list: BanRow['servers']) {
  const groups = new Map<string, { servers: number[]; until: number | null; reason: string | null; by: string | null; at: number | null; proof?: string }>();
  for (const s of list) {
    const key = [s.until === null ? 'x' : Math.round(s.until / 3_600_000), s.reason, s.by, s.proof].join('|');
    const g = groups.get(key);
    if (g) {
      g.servers.push(s.server);
      if (s.at !== null && (g.at === null || s.at < g.at)) g.at = s.at;
    } else groups.set(key, { ...s, servers: [s.server] });
  }
  return [...groups.values()];
}

/**
 * Every running ban, one row per player: the whole game and each server, with who set it, why, since and until when, and one
 * « Unban », with its reason, that lifts what the row shows (a whole-game unban is also ordered to every server). Filtered as you type.
 */
export function BansList({ rows, ready, canGameBan, teams = [] }: { rows: BanRow[]; ready: number[]; canGameBan: boolean; teams?: Team[] }) {
  const t = useT();
  const serverName = useServerName();
  const b = t.bans;
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const { send, busy, spins } = useModeration();
  // case, accents, spaces and dashes ignored (« dark knight » finds « Dark-Knight »)
  const shown = q.trim()
    ? rows.filter((r) => [r.steamId, r.name, r.game?.reason, r.game?.by, ...r.servers.flatMap((s) => [s.reason, s.by])].some((v) => looseIncludes(v, q)))
    : rows;

  const whoIs = (r: BanRow) => (r.name ? `${r.name} (${r.steamId})` : r.steamId);
  const readyOf = (r: BanRow) => r.servers.map((s) => s.server).filter((s) => ready.includes(s));
  const question = (r: BanRow) => (r.game && canGameBan ? b.confirmUnbanGame(whoIs(r)) : b.confirmUnbanServers(whoIs(r), readyOf(r).map(serverName).join(', ')));
  async function unban(r: BanRow, reason: string): Promise<boolean> {
    const who = whoIs(r);
    const servers = readyOf(r);
    setStatus(null);
    const res = await send({ action: 'unban', steamId: r.steamId, reason, ...(r.game && canGameBan ? { scope: 'game' } : { scope: 'server', servers }) }, r.steamId);
    setStatus(res.status === 200 ? { ok: true, msg: b.unbanned(who) } : { ok: false, msg: res.status === 502 ? b.failedSite : res.status === 0 ? t.send.network : t.send.refused });
    return res.status === 200;
  }

  const until = (ms: number | null) => (ms === null ? b.permanent : b.until(t.dateTime(ms)));
  const meta = (x: { reason: string | null; by: string | null; at: number | null }) =>
    [x.reason, x.by ? t.admin.by(x.by) : null, x.at ? b.since(t.shortDateTime(x.at)) : null].filter(Boolean).join(' · ');

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor="bans-q" className="text-sm font-bold text-muted">{b.search}</label>
        <input id="bans-q" type="search" className={`${control} md:max-w-md`} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      </div>
      <p role="status" className={`text-sm ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? b.shown(shown.length, rows.length)}</p>
      {rows.length === 0 ? <EmptyState title={b.noneTitle} reason={b.none} /> : shown.length === 0 ? <EmptyState title={b.noMatchTitle} reason={b.noMatch} /> : (
        <ol aria-label={b.listTitle}>
          {shown.map((r) => {
            const lift = (!!r.game && canGameBan) || r.servers.some((s) => ready.includes(s.server));
            return (
              <li key={r.steamId} className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-1.5 border-t border-line py-2.5">
                <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-3">
                    {/* their team (a cheater's mates are worth a look): types only from lib/teams, which reads the database */}
                    <TeamMark team={teams.find((tm) => tm.members.some((m) => m.id === r.steamId))} t={t} />
                    <Link href={`/players/${r.steamId}`} className="font-bold underline decoration-line underline-offset-2 hover:decoration-text">{isBlankName(r.name) ? r.steamId : r.name}</Link>
                    <span className="num text-xs text-muted">{r.steamId}</span>
                  </p>
                  {r.game ? (
                    <p className="text-sm">
                      <span className="font-bold text-warn">{b.scopeGame} · {until(r.game.until)}</span>
                      <span className="text-muted"> · {meta(r.game)}</span>
                      {r.game.evidence ? (
                        <span className="block break-words text-xs text-muted">
                          {b.evidence}{t.common.colon}{r.game.evidenceHref ? <Link href={r.game.evidenceHref} className="underline underline-offset-2">{r.game.evidence}</Link> : <LinkedText text={r.game.evidence} />}
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                  {fold(r.servers).map((g) => (
                    <p key={g.servers.join()} className="text-sm">
                      <span className="font-bold">{g.servers.map(serverName).join(', ')}</span> <span className="font-bold text-warn">{until(g.until)}</span>
                      <span className="text-muted"> · {meta(g)}</span>
                      {g.proof ? <span className="block break-words text-xs text-muted">{b.evidence}{t.common.colon}<LinkedText text={g.proof} /></span> : null}
                    </p>
                  ))}
                </div>
                {lift ? (
                  <ReasonForm
                    label={b.unban} ariaLabel={`${b.unban} ${r.name ?? r.steamId}`} question={question(r)} submit={b.unban}
                    busy={busy} spins={spins(r.steamId)} onSend={(reason) => unban(r, reason)}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
