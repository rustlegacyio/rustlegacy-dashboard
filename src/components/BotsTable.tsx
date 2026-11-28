import Link from 'next/link';
import type { BotsView } from '@/lib/screens/bots-view';
import { BOTS_PERIODS, botsHref, type BotsParams } from '@/lib/screens/bots-params';
import type { BotRow } from '@/lib/queries/bots';
import type { T } from '@/lib/i18n';
import { ChatLog } from './ChatLog';
import { EmptyState } from './EmptyState';
import { FeedRow } from './FeedRow';
import { Panel } from './Panel';
import { segClass, segGroup } from './tab-class';

type Tone = { dot: string; key: keyof T['bots']['tone'] };

/** The dot is decoration: the state is always written next to the name (`t.bots.tone[key]`). */
export function botTone(b: BotRow): Tone {
  const s = (b.state ?? '').toLowerCase();
  if (b.hp === 0 || /dead|mort/.test(s)) return { dot: 'bg-muted', key: 'dead' };
  if (/respawn|reap/.test(s)) return { dot: 'bg-muted', key: 'respawn' };
  if (/combat|fight|attack|engage/.test(s)) return { dot: 'bg-critical', key: 'combat' };
  return { dot: 'bg-good', key: 'active' };
}

const th = 'font-bold px-3 py-2 text-left text-xs text-muted';
const td = 'px-3 py-2 align-top';
const metres = (n: number | null) => (n === null ? '—' : `${Math.round(n)}`);

export function BotsPeriodNav({ params, t }: { params: BotsParams; t: T }) {
  return (
    <nav aria-label={t.common.period} className="flex items-center gap-2">
      <span className="text-sm font-bold text-muted">{t.common.period}</span>
      <ul className={segGroup}>
        {BOTS_PERIODS.map((p) => {
          const active = p.value === params.period;
          return (
            <li key={p.value}>
              <Link href={botsHref({ period: p.value, scope: params.scope })} aria-current={active ? 'true' : undefined} className={segClass(active)} scroll={false}>
                {t.periods[p.value]}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Current bots (latest [Bots] line of each server) with their kills and deaths over the chosen period. */
export function BotsTable({ view, t, periodLabel = t.bots.overPeriod }: { view: BotsView; t: T; periodLabel?: string }) {
  const n = view.bots.length;
  // Columns the game does not fill yet (no bot has a value) are left out rather than shown as a wall of dashes.
  const hasKit = view.bots.some((b) => b.kit !== null);
  const hasWeapon = view.bots.some((b) => b.weapon !== null);
  return (
    <Panel id="bots-now-title" title={t.bots.now} icon="bots" aside={n ? t.bots.count(n) : undefined}>
      {!view.hasSnapshot ? (
        <EmptyState title={t.bots.emptyTitle} reason={t.bots.empty} />
      ) : n === 0 ? (
        <EmptyState title={t.bots.noneTitle} reason={t.bots.none} />
      ) : (
        <div role="region" aria-label={t.bots.table} tabIndex={0} className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-base">
            <caption className="sr-only">{t.bots.caption(periodLabel)}</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={th}>{t.bots.cols.bot}</th>
                <th scope="col" className={th}>{t.bots.cols.state}</th>
                <th scope="col" className={th}>{t.bots.cols.goal}</th>
                <th scope="col" className={`${th} text-right`}>{t.bots.cols.hp}</th>
                {hasKit ? <th scope="col" className={th}>{t.bots.cols.kit}</th> : null}
                {hasWeapon ? <th scope="col" className={th}>{t.bots.cols.weapon}</th> : null}
                <th scope="col" className={`${th} text-right`}>{t.bots.cols.pos}</th>
                <th scope="col" className={`${th} text-right`}>{t.bots.cols.kills}</th>
                <th scope="col" className={`${th} text-right`}>{t.bots.cols.deaths}</th>
              </tr>
            </thead>
            <tbody>
              {view.bots.map((b) => {
                const tone = botTone(b);
                return (
                  <tr key={`${b.server}-${b.id ?? b.name}`} className="border-t border-line">
                    <th scope="row" className={`${td} text-left font-normal`}>
                      <span className="block">{b.name ?? b.id ?? t.bots.bot}</span>
                      <span className="text-xs text-muted"><span className="sr-only">{t.common.server}</span><span className="num">#{b.server}</span></span>
                    </th>
                    <td className={td}>
                      <span className="flex items-center gap-2">
                        <span aria-hidden="true" className={`h-2 w-2 flex-none ${tone.dot}`} />
                        {t.bots.tone[tone.key]}
                      </span>
                    </td>
                    <td className={td}>{b.goal ?? '—'}</td>
                    <td className={`${td} num text-right`}>
                      {b.hp === null ? '—' : (
                        <span className="inline-flex items-center gap-2">
                          <span aria-hidden="true" className="inline-block h-1.5 w-14 bg-panel-2">
                            <span className={`block h-full ${b.hp <= 30 ? 'bg-warn' : 'bg-good'}`} style={{ width: `${Math.max(0, Math.min(100, b.hp))}%` }} />
                          </span>
                          {b.hp}
                        </span>
                      )}
                    </td>
                    {hasKit ? <td className={td}>{b.kit ?? '—'}</td> : null}
                    {hasWeapon ? <td className={td}>{b.weapon ?? '—'}</td> : null}
                    <td className={`${td} num whitespace-nowrap text-right`}>
                      {b.x === null || b.y === null ? '—' : `${metres(b.x)}, ${metres(b.y)}`}
                    </td>
                    <td className={`${td} num text-right`}>{b.periodKills}</td>
                    <td className={`${td} num text-right`}>{b.periodDeaths}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {view.hasSnapshot && n > 0 ? (
        <p className="text-xs text-muted">{t.bots.note(periodLabel)}</p>
      ) : null}
    </Panel>
  );
}

export function BotsHistory({ view, periodLabel, t }: { view: BotsView; periodLabel: string; t: T }) {
  const full = view.history.length >= view.historyLimit;
  return (
    <Panel id="bots-history-title" title={t.bots.history} icon="clock" aside={periodLabel}>
      {view.history.length === 0 ? (
        <EmptyState title={t.bots.historyEmptyTitle} reason={t.bots.historyEmpty} />
      ) : (
        <>
          <ul>{view.history.map((e) => <FeedRow key={e.id} event={e} withDate t={t} />)}</ul>
          {full ? <p className="text-xs text-muted">{t.bots.historyFull(view.historyLimit)}</p> : null}
        </>
      )}
    </Panel>
  );
}

/** Bot messages and what players whispered to them, newest first; read-only (bots are not answered from here). */
export function BotsChat({ view, periodLabel, t }: { view: BotsView; periodLabel: string; t: T }) {
  return (
    <Panel id="bots-chat-title" title={t.bots.chat} icon="chat" aside={periodLabel}>
      {view.chat.length === 0 ? (
        <EmptyState title={t.bots.chatEmptyTitle} reason={t.bots.chatEmpty} />
      ) : (
        <>
          <ChatLog lines={[...view.chat].reverse()} newestFirst online={new Set()} replyHref={() => ''} t={t} />
          {view.chat.length >= view.historyLimit ? <p className="text-xs text-muted">{t.bots.historyFull(view.historyLimit)}</p> : null}
        </>
      )}
    </Panel>
  );
}
