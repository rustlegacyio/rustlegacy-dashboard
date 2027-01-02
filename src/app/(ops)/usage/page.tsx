import Link from '@/components/HoverLink';
import { DataTable, td, th } from '@/components/DataTable';
import { EmptyState } from '@/components/EmptyState';
import { KpiTile } from '@/components/KpiTile';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { segClass, segGroup } from '@/components/tab-class';
import { getDb } from '@/lib/db/instance';
import { FEATURE_USES, type FeatureGroup } from '@/lib/feature-uses';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { USAGE_DAYS } from '@/lib/retention';
import { parseScope, scopeHref } from '@/lib/scope';
import type { SearchParams } from '@/lib/screens/players-params';
import { getUsageView, type Preset, type SettingOption, type Split, type Tally, USAGE_PERIODS, type UsageShare, type UsageView } from '@/lib/screens/usage-view';
import { PLAYED_MARKS } from '@/lib/usage';

export const dynamic = 'force-dynamic';

const right = `${td} whitespace-nowrap text-right`;
const rightHead = `${th} text-right`;
const rowHead = 'py-2 pr-3 text-left font-normal';
const groupHead = `${rowHead} whitespace-nowrap`;

const pct = (t: T, part: number, whole: number) => (whole > 0 ? t.percent(part / whole) : '—');

function Group({ preset, fresh, t }: { preset: Preset; fresh: boolean; t: T }) {
  return <>{t.usage.presets[preset]} <span className="text-sm text-muted">{`· ${fresh ? t.usage.fresh : t.usage.others}`}</span></>;
}

/** A value of a graphics option as Options shows it: a percent, Off/On, or a shadow quality. */
function settingValue(option: SettingOption, value: string, u: T['usage']): string {
  if (option === 'render' || option === 'grass') return `${value} %`;
  if (option === 'shadows') return u.setShadows[Number(value)] ?? value;
  return value === '1' ? u.setOn : u.setOff;
}

/** One property of the PCs: each group with its share of the launches that sent it. */
function Counts({ title, rows, unit = '', names = {}, t }: { title: string; rows: Tally; unit?: string; names?: Record<string, string>; t: T }) {
  const whole = rows.reduce((sum, r) => sum + r.n, 0);
  return (
    <DataTable label={title} caption={title} min="min-w-0" head={<><th scope="col" className={th}>{title}</th><th scope="col" className={rightHead}>{t.usage.hwShare}</th></>}>
      {rows.map((r) => (
        <tr key={r.value} className="border-t border-line">
          <th scope="row" className={rowHead}>{`${names[r.value] ?? r.value}${unit}`}</th>
          <td className={`${td} text-right`}><span className="whitespace-nowrap">{pct(t, r.n, whole)}</span> <span className="text-xs text-muted">{`(${t.num(r.n)})`}</span></td>
        </tr>
      ))}
    </DataTable>
  );
}

/** What each group did at least once, as a share of that group: the launches for the menus, the sessions in a game for its features. */
function Shares({ kind, view, t }: { kind: UsageShare; view: UsageView; t: T }) {
  const u = t.usage;
  const names: Record<string, string> = u.values[kind];
  const whole = kind === 'use' ? view.inGame : view.sessions;
  const cell = (r: Split, k: keyof Split) => (
    <td className={`${td} text-right`}><span className="whitespace-nowrap">{pct(t, r[k], whole[k])}</span> <span className="text-xs text-muted">{`(${t.num(r[k])})`}</span></td>
  );
  return (
    <DataTable
      label={u.shares[kind]}
      caption={`${u.shares[kind]}. ${u.sharesNote}`}
      min="min-w-0"
      head={<>
        <th scope="col" className={th}>{u.shares[kind]}</th>
        <th scope="col" className={rightHead}>{u.fresh}</th>
        <th scope="col" className={rightHead}>{u.others}</th>
      </>}
    >
      {view.shares[kind].map((r) => (
        <tr key={r.value} className="border-t border-line">
          <th scope="row" className={rowHead}>{names[r.value]}</th>
          {cell(r, 'fresh')}
          {cell(r, 'others')}
        </tr>
      ))}
    </DataTable>
  );
}

/** One feature of the game: how many times each thing was done, on every server together. */
function Uses({ group, uses, t }: { group: FeatureGroup; uses: UsageView['uses']; t: T }) {
  const u = t.usage;
  const title = u.usesGroups[group];
  return (
    <DataTable label={title} caption={title} min="min-w-0" head={<><th scope="col" className={th}>{title}</th><th scope="col" className={rightHead}>{u.usesCount}</th></>}>
      {FEATURE_USES[group].map((k) => (
        <tr key={k} className="border-t border-line">
          <th scope="row" className={rowHead}>{u.usesNames[k]}</th>
          {/* the seconds are only sent to work out the average wait */}
          <td className={right}>{k !== 'queue_wait_s' ? t.num(uses[k] ?? 0) : uses.queue_admitted ? t.duration(Math.round((uses[k] ?? 0) / uses.queue_admitted)) : '—'}</td>
        </tr>
      ))}
    </DataTable>
  );
}

/** Usage (official dashboard only): what the players who agreed do in the game, from its anonymous events. */
export default async function UsagePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const period = USAGE_PERIODS.find((p) => p.value === sp.period) ?? USAGE_PERIODS[1];
  const tab = sp.tab === 'perf' ? 'perf' : 'players';
  const query = (p: string, tb: string) => `period=${p}${tb === 'perf' ? '&tab=perf' : ''}`;
  const nowMs = Date.now();
  const t = await getT();
  const u = t.usage;
  const v = getUsageView(getDb(), nowMs - period.ms, nowMs);
  const sessions = v.sessions.fresh + v.sessions.others;
  const joined = v.joined.fresh + v.joined.others;
  const used = Object.keys(v.uses).length > 0;
  // the counters of the servers need no player's agreement
  const empty = sessions + v.inGame.fresh + v.inGame.others === 0 && !(used && tab === 'players');
  const none = <p className="text-sm text-muted">{u.none}</p>;
  const official = (rows: { kind: string; median: number }[]) => rows.find((r) => r.kind === 'official')?.median ?? null;
  const share = (label: string, part: number, whole: number) =>
    ({ label, value: pct(t, part, whole), sub: u.outOf(t.num(part), t.num(whole)), empty: '' });
  return (
    <>
      <PageHead title={t.screens['/usage']} icon="clock" sub={u.help(USAGE_DAYS)}>
        <nav aria-label={u.tab} className="flex items-center gap-2">
          <ul className={segGroup}>
            {(['players', 'perf'] as const).map((tb) => (
              <li key={tb}>
                <Link href={scopeHref('/usage', query(period.value, tb), parseScope(sp))} aria-current={tb === tab ? 'page' : undefined} className={segClass(tb === tab)} scroll={false}>
                  {tb === 'perf' ? u.tabPerf : u.tabPlayers}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label={t.common.period} className="flex items-center gap-2">
          <span className="text-sm font-bold text-muted">{t.common.period}</span>
          <ul className={segGroup}>
            {USAGE_PERIODS.map((p) => (
              <li key={p.value}>
                <Link href={scopeHref('/usage', query(p.value, tab), parseScope(sp))} aria-current={p === period ? 'true' : undefined} className={segClass(p === period)} scroll={false}>
                  {t.periods[p.value]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </PageHead>
      {empty ? <EmptyState title={u.emptyTitle} reason={u.emptyReason} /> : tab === 'perf' ? (
        <>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiTile kpi={{ label: u.hwMeasured, value: t.num(v.perf.crashes.launches), sub: u.hwMeasuredSub, empty: '' }} icon="system" />
            <KpiTile kpi={share(u.crashKpi, v.perf.crashes.crashed, v.perf.crashes.launches)} icon="warn" />
            <KpiTile kpi={{ label: u.loadKpi, value: official(v.perf.load) === null ? '—' : t.duration(official(v.perf.load)!), sub: u.officialSub, empty: '' }} icon="join" />
            <KpiTile kpi={{ label: u.pingKpi, value: official(v.perf.ping) === null ? '—' : `${t.num(official(v.perf.ping)!)} ms`, sub: u.officialSub, empty: '' }} icon="join" />
          </dl>

          <Panel id="usage-fps" title={u.fps} icon="chart">
            <p className="text-sm text-muted">{u.fpsNote}</p>
            {v.fps.length ? (
              <DataTable
                label={u.fps}
                caption={`${u.fps}. ${u.fpsNote}`}
                min="min-w-[960px]"
                head={<>
                  <th scope="col" className={th}>{u.fpsGraphics}</th>
                  {[u.fpsGames, u.fpsMeasures, u.fpsMedian, u.fpsP10, u.fpsUnder30, u.fpsLow, u.fpsTimeUnder30, u.fpsGpu, u.fpsGpuBound, u.fpsStutter, u.fpsFreezes].map((h, i) => <th key={i} scope="col" className={rightHead}>{h}</th>)}
                </>}
              >
                {v.fps.map((r) => {
                  const [level, look] = r.graphics.split(':') as [keyof typeof u.fpsLevels, string];
                  return (
                    <tr key={r.graphics} className="border-t border-line">
                      <th scope="row" className={groupHead}>{u.fpsLevels[level]} <span className="text-sm text-muted">{`· ${look === 'enhanced' ? u.fpsEnhanced : u.fpsLegacy}`}</span></th>
                      <td className={`${right} text-muted`}>{t.num(r.games)}</td>
                      <td className={`${right} text-muted`}>{t.num(r.measures)}</td>
                      <td className={right}>{t.num(r.median)}</td>
                      <td className={right}>{t.num(r.p10)}</td>
                      <td className={right}>{t.percent(r.under30)}</td>
                      <td className={right}>{r.low === null ? '—' : t.num(r.low)}</td>
                      <td className={right}>{r.timeUnder30 === null ? '—' : t.percent(r.timeUnder30 / 100)}</td>
                      <td className={right}>{r.gpuMs === null ? '—' : t.num(r.gpuMs)}</td>
                      <td className={right}>{r.gpuBound === null ? '—' : t.percent(r.gpuBound / 100)}</td>
                      <td className={right}>{r.stutter === null ? '—' : t.num(r.stutter)}</td>
                      <td className={right}>{r.freezes === null ? '—' : t.num(r.freezes)}</td>
                    </tr>
                  );
                })}
              </DataTable>
            ) : none}
          </Panel>

          <div className="grid items-start gap-5 xl:grid-cols-2">
            <Panel id="usage-connection" title={u.loadTitle} icon="join">
              <p className="text-sm text-muted">{u.loadNote}</p>
              {v.perf.load.length + v.perf.ping.length + v.perf.net.length ? (
                <DataTable
                  label={u.loadTitle}
                  caption={`${u.loadTitle}. ${u.loadNote}`}
                  min="min-w-[800px]"
                  head={<>
                    <th scope="col" className={th}>{u.kind}</th>
                    {[u.loadCol, u.loadP90, u.pingCol, u.pingP90, u.jitterCol, u.qualityCol, u.netInCol, u.netOutCol].map((h, i) => <th key={i} scope="col" className={rightHead}>{h}</th>)}
                  </>}
                >
                  {(['official', 'community', 'lobby'] as const).map((kind) => {
                    const load = v.perf.load.find((r) => r.kind === kind);
                    const ping = v.perf.ping.find((r) => r.kind === kind);
                    const net = v.perf.net.find((r) => r.kind === kind);
                    if (!load && !ping && !net) return null;
                    return (
                      <tr key={kind} className="border-t border-line">
                        <th scope="row" className={rowHead}>{u.kinds[kind]}</th>
                        <td className={right}>{load ? t.duration(load.median) : '—'}</td>
                        <td className={right}>{load ? t.duration(load.p90) : '—'}</td>
                        <td className={right}>{ping ? `${t.num(ping.median)} ms` : '—'}</td>
                        <td className={right}>{ping ? `${t.num(ping.p90)} ms` : '—'}</td>
                        <td className={right}>{net?.jitter == null ? '—' : `${t.num(net.jitter)} ms`}</td>
                        <td className={right}>{net?.quality == null ? '—' : t.percent(net.quality / 100)}</td>
                        <td className={right}>{net?.netIn == null ? '—' : `${t.num(net.netIn)} KB/s`}</td>
                        <td className={right}>{net?.netOut == null ? '—' : `${t.num(net.netOut)} KB/s`}</td>
                      </tr>
                    );
                  })}
                </DataTable>
              ) : none}
              {v.perf.crashes.crashed ? (
                <p className="text-sm text-muted">{u.crashWhere(v.perf.crashes.where.map((r) => `${r.value === 'menu' ? u.crashMenu : u.kinds[r.value as keyof typeof u.kinds]} ${t.num(r.n)}`).join(' · '), v.perf.crashes.medianMinutes === null ? '—' : t.duration(v.perf.crashes.medianMinutes * 60))}</p>
              ) : null}
            </Panel>
            <Panel id="usage-settings" title={u.setTitle} icon="system">
              <p className="text-sm text-muted">{u.setNote}</p>
              {v.perf.settings.length ? (
                <DataTable
                  label={u.setTitle}
                  caption={`${u.setTitle}. ${u.setNote}`}
                  min="min-w-[420px]"
                  head={<>
                    <th scope="col" className={th}>{u.setOption}</th>
                    <th scope="col" className={th}>{u.setValue}</th>
                    {[u.fpsMeasures, u.fpsMedian].map((h) => <th key={h} scope="col" className={rightHead}>{h}</th>)}
                  </>}
                >
                  {v.perf.settings.map((r, i) => (
                    <tr key={`${r.option}${r.value}`} className={i === 0 || v.perf.settings[i - 1].option !== r.option ? 'border-t border-line' : ''}>
                      <th scope="row" className={rowHead}>{i === 0 || v.perf.settings[i - 1].option !== r.option ? u.setOptions[r.option] : ''}</th>
                      <td className="py-2 pr-3">{settingValue(r.option, r.value, u)}</td>
                      <td className={`${right} text-muted`}>{t.num(r.measures)}</td>
                      <td className={right}>{t.num(r.fps)}</td>
                    </tr>
                  ))}
                </DataTable>
              ) : none}
            </Panel>
          </div>


          <Panel id="usage-hardware" title={u.hw} icon="system">
            <p className="text-sm text-muted">{u.hwNote}{v.hardware.memory ? ` ${u.hwMemory(t.num(v.hardware.memory.median), t.num(v.hardware.memory.p90))}` : ''}</p>
            {v.hardware.launches ? (
              <div className="flex flex-col gap-6">
                <DataTable
                  label={u.hwGpu}
                  caption={u.hwGpu}
                  min="min-w-[560px]"
                  head={<>
                    <th scope="col" className={th}>{u.hwGpu}</th>
                    {[u.hwLaunches, u.hwVram, u.fpsMedian].map((h) => <th key={h} scope="col" className={rightHead}>{h}</th>)}
                  </>}
                >
                  {v.hardware.gpus.map((r) => (
                    <tr key={r.name} className="border-t border-line">
                      <th scope="row" className={rowHead}>{r.name}</th>
                      <td className={right}>{pct(t, r.launches, v.hardware.launches)} <span className="text-xs text-muted">{`(${t.num(r.launches)})`}</span></td>
                      <td className={right}>{r.vram === null ? '—' : `${t.num(r.vram)} GB`}</td>
                      <td className={right}>{r.fps === null ? '—' : t.num(r.fps)}</td>
                    </tr>
                  ))}
                </DataTable>
                <div className="grid items-start gap-x-10 gap-y-6 md:grid-cols-2 xl:grid-cols-4">
                  <Counts title={u.hwVendor} rows={v.hardware.vendors} names={{ other: u.hwOther }} t={t} />
                  <Counts title={u.hwRam} rows={v.hardware.ram} unit=" GB" t={t} />
                  <Counts title={u.hwThreads} rows={v.hardware.threads} t={t} />
                  <Counts title={u.hwOs} rows={v.hardware.os} names={{ windows11: 'Windows 11', windows10: 'Windows 10', other: u.hwOther }} t={t} />
                  <Counts title={u.hwScreen} rows={v.hardware.screens} t={t} />
                  <Counts title={u.hwRefresh} rows={v.hardware.refresh} unit=" Hz" t={t} />
                  <Counts title={u.hwLang} rows={v.hardware.langs} names={{ en: 'English', de: 'Deutsch', es: 'Español', fr: 'Français', it: 'Italiano', pt: 'Português', ru: 'Русский' }} t={t} />
                </div>
              </div>
            ) : none}
          </Panel>
        </>
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiTile kpi={{ label: u.sessions, value: t.num(sessions), sub: u.sessionsSub, empty: '' }} icon="start" />
            <KpiTile kpi={share(u.firstLaunches, v.sessions.fresh, sessions)} icon="players" />
            <KpiTile kpi={share(u.joined, joined, sessions)} icon="join" />
            <KpiTile kpi={share(u.joinedFresh, v.joined.fresh, v.sessions.fresh)} icon="join" />
          </dl>

          <Panel id="usage-still" title={u.still} icon="clock">
            <p className="text-sm text-muted">{u.stillNote}</p>
            {v.still.length ? (
              <DataTable
                label={u.still}
                caption={`${u.still}. ${u.stillNote}`}
                min="min-w-[900px]"
                head={<>
                  <th scope="col" className={th}>{u.preset}</th>
                  <th scope="col" className={rightHead}>{u.gamesCount}</th>
                  {PLAYED_MARKS.map((m) => <th key={m} scope="col" className={rightHead}>{t.duration(m * 60)}</th>)}
                </>}
              >
                {v.still.map((r) => (
                  <tr key={`${r.preset}${r.fresh}`} className="border-t border-line">
                    <th scope="row" className={groupHead}><Group preset={r.preset} fresh={r.fresh} t={t} /></th>
                    <td className={`${right} text-muted`}>{t.num(r.games)}</td>
                    {r.shares.map((x, i) => <td key={PLAYED_MARKS[i]} className={right}>{x === null ? '—' : t.percent(x)}</td>)}
                  </tr>
                ))}
              </DataTable>
            ) : none}
          </Panel>

          <div className="grid items-start gap-5 xl:grid-cols-2">
            <Panel id="usage-card" title={u.card} icon="system">
              <p className="text-sm text-muted">{u.cardNote}</p>
              {v.cards.length ? (
                <DataTable
                  label={u.card}
                  caption={`${u.card}. ${u.cardNote}`}
                  min="min-w-[560px]"
                  head={<>
                    <th scope="col" className={th}>{u.preset}</th>
                    {[u.cardAuto, u.cardBadge, u.cardMedian, u.cardJoined, u.cardClosed].map((h) => <th key={h} scope="col" className={rightHead}>{h}</th>)}
                  </>}
                >
                  {v.cards.map((r) => (
                    <tr key={`${r.preset}${r.fresh}`} className="border-t border-line">
                      <th scope="row" className={groupHead}><Group preset={r.preset} fresh={r.fresh} t={t} /></th>
                      <td className={right}>{t.num(r.auto)}</td>
                      <td className={right}>{t.num(r.badge)}</td>
                      <td className={right}>{r.medianS === null ? '—' : t.duration(r.medianS)}</td>
                      <td className={right}>{pct(t, r.joined, r.auto + r.badge)}</td>
                      <td className={right}>{pct(t, r.closed, r.auto + r.badge)}</td>
                    </tr>
                  ))}
                </DataTable>
              ) : none}
            </Panel>
            <Panel id="usage-games" title={u.games} icon="join">
              {v.games.length ? (
                <DataTable
                  label={u.games}
                  caption={u.games}
                  min="min-w-[560px]"
                  head={<>
                    <th scope="col" className={th}>{u.kind}</th>
                    <th scope="col" className={th}>{u.preset}</th>
                    {[u.fresh, u.others, u.changed].map((h) => <th key={h} scope="col" className={rightHead}>{h}</th>)}
                  </>}
                >
                  {v.games.map((r) => (
                    <tr key={`${r.kind}${r.preset}`} className="border-t border-line">
                      <th scope="row" className={rowHead}>{u.kinds[r.kind]}</th>
                      <td className="py-2 pr-3">{u.presets[r.preset]}</td>
                      <td className={right}>{t.num(r.fresh)}</td>
                      <td className={right}>{t.num(r.others)}</td>
                      <td className={right}>{pct(t, r.changed, r.fresh + r.others)}</td>
                    </tr>
                  ))}
                </DataTable>
              ) : none}
            </Panel>
          </div>

          <Panel id="usage-shares" title={u.sharesTitle} icon="chart">
            <p className="text-sm text-muted">{u.sharesNote}</p>
            <div className="grid items-start gap-x-10 gap-y-6 md:grid-cols-2">
              <Shares kind="use" view={v} t={t} />
              <Shares kind="panel" view={v} t={t} />
              <Shares kind="server_tab" view={v} t={t} />
              <div className="flex flex-col gap-6">
                <Shares kind="filter" view={v} t={t} />
                <Shares kind="card_tab" view={v} t={t} />
                <Shares kind="store_item" view={v} t={t} />
              </div>
            </div>
          </Panel>

          <Panel id="usage-features" title={u.usesTitle} icon="chart">
            <p className="text-sm text-muted">{u.usesNote}</p>
            {used ? (
              <div className="grid items-start gap-x-10 gap-y-6 md:grid-cols-2 xl:grid-cols-3">
                {(Object.keys(FEATURE_USES) as FeatureGroup[]).map((g) => <Uses key={g} group={g} uses={v.uses} t={t} />)}
              </div>
            ) : none}
          </Panel>
        </>
      )}
    </>
  );
}
