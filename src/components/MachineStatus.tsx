import Link from 'next/link';
import type { T } from '@/lib/i18n';
import { MACHINE_PERIODS, type MachineParams, machineHref } from '@/lib/screens/machine-params';
import type { MachinePoint } from '@/lib/queries/machine';
import { type MachineView, ratioPercent, type ServiceView } from '@/lib/screens/machine-view';
import { isAgentSilent } from '@/lib/silence';
import { logsHref } from '@/lib/screens/logs-params';
import { sanitizeLogLine } from '@/lib/screens/log-text';

import { EmptyState } from './EmptyState';
import { segClass, segGroup } from './tab-class';
import { Panel } from './Panel';

const fmtLoad = (n: number, t: T) => (Number.isFinite(n) ? t.fixed(n, 2) : '—');
const pct = (n: number | null, t: T) => (n === null ? t.machine.pctUnknown : `${n} %`);

function Tile({ label, value, sub, children }: { label: string; value: string; sub: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-t-[3px] border-accent bg-panel px-5 py-4">
      <dt className="text-[13px] font-normal text-muted">{label}</dt>
      <dd className="num text-[32px] font-semibold leading-[1.1]">{value}</dd>
      <dd className="num text-xs text-muted">{sub}</dd>
      {children}
    </div>
  );
}

function ServiceBlock({ s, t }: { s: ServiceView; t: T }) {
  const state = t.machine.state[s.active === null ? 'unknown' : s.active ? 'active' : 'stopped'];
  const dot = s.active === null ? 'bg-muted' : s.active ? 'bg-good' : 'bg-critical';
  return (
    <div className="flex min-w-0 flex-col gap-2 bg-panel px-5 py-4">
      <h3 className="num text-base font-semibold">{`${s.name} · ${t.common.server}#${s.id}`}</h3>
      <p className="flex items-center gap-2 text-base">
        <span aria-hidden="true" className={`h-[10px] w-[10px] flex-none ${dot}`} />
        <span className="sr-only">{t.machine.stateLabel}</span>
        {state}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">{t.machine.memory}</dt>
        <dd className="num">{s.memoryBytes === null ? '—' : t.bytes(s.memoryBytes)}</dd>
        <dt className="text-muted">{t.machine.restarts}</dt>
        <dd className="num">
          {s.restarts}
          {s.restartsDelta > 0 ? <span className="text-warn">{t.machine.restartsDelta(s.restartsDelta)}</span> : null}
        </dd>
      </dl>
    </div>
  );
}

export function MachinePeriodNav({ params, t }: { params: MachineParams; t: T }) {
  return (
    <nav aria-label={t.common.period} className="flex items-center gap-2">
      <span className="text-sm font-bold text-muted">{t.common.period}</span>
      <ul className={segGroup}>
        {MACHINE_PERIODS.map((p) => {
          const active = p.value === params.period;
          return (
            <li key={p.value}>
              <Link
                href={machineHref({ period: p.value, scope: params.scope })}
                aria-current={active ? 'true' : undefined}
                className={segClass(active)}
                scroll={false}
              >
                {t.periods[p.value]}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function HostTiles({ latest, t }: { latest: MachinePoint; t: T }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Tile
        label={t.machine.memAvailable}
        value={t.bytes(latest.memAvailable)}
        sub={
          latest.memTotal > 0
            ? t.machine.memOf(t.bytes(latest.memTotal), pct(ratioPercent(latest.memAvailable, latest.memTotal), t))
            : t.machine.totalUnknown
        }
      />
      <Tile label={t.charts.load} value={fmtLoad(latest.load1, t)} sub={t.machine.loadSub} />
      <Tile
        label={t.charts.disk}
        value={latest.diskTotal > 0 ? pct(ratioPercent(latest.diskUsed, latest.diskTotal), t) : '—'}
        sub={latest.diskTotal > 0 ? t.machine.diskOf(t.bytes(latest.diskUsed), t.bytes(latest.diskTotal)) : t.machine.totalUnknown}
      />
    </dl>
  );
}

export function MachineStatus({ view, labels, nowMs, t }: { view: MachineView; labels: string[]; nowMs: number; t: T }) {
  const { agent } = view;
  const latest = view.machines.map((m) => m.latest?.ts ?? 0).reduce((a, b) => Math.max(a, b), 0);
  const silent = isAgentSilent(agent?.lastSeen ?? null, nowMs);
  const many = view.machines.length > 1;
  const mainLabel = labels[view.machines.findIndex((m) => m.host === '')];
  const ago = (ts: number) => ` · ${t.common.ago(t.duration(Math.max(0, nowMs - ts) / 1000))}`;
  return (
    <>
      <Panel id="machine-now-title" title={t.machine.now} icon="machine" aside={latest ? t.machine.measuredAt(t.dateTime(latest)) : undefined}>
        {view.state === 'ok' ? (
          view.machines.map((m, i) => (
            <section key={m.host} aria-label={many ? labels[i] : undefined} className={`flex flex-col gap-3 ${i > 0 ? 'mt-3 border-t border-line pt-5' : ''}`}>
              {many ? <h3 className="text-sm font-bold uppercase tracking-wider text-muted">{labels[i]}</h3> : null}
              {m.latest ? <HostTiles latest={m.latest} t={t} /> : <EmptyState title={t.machine.noSamplesTitle} reason={t.machine.noSamples} />}
              <div className="grid gap-3 md:grid-cols-2">
                {m.services.map((s) => <ServiceBlock key={s.id} s={s} t={t} />)}
              </div>
            </section>
          ))
        ) : view.state === 'no-samples' ? (
          <EmptyState title={t.machine.noSamplesTitle} reason={t.machine.noSamples} />
        ) : (
          <EmptyState title={t.machine.neverTitle} reason={t.machine.never} />
        )}
      </Panel>

      <Panel id="agent-title" title={t.machine.agent} icon="agent">
        {agent ? (
          <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-base">
            <dt className="text-muted">{many && mainLabel ? `${t.machine.lastSeen} · ${mainLabel}` : t.machine.lastSeen}</dt>
            <dd className="num">
              {t.dateTime(agent.lastSeen)}
              <span className={silent ? 'text-warn' : 'text-muted'}>
                {` · ${t.common.ago(t.duration(Math.max(0, nowMs - agent.lastSeen) / 1000))}`}
                {silent ? t.machine.silent : ''}
              </span>
            </dd>
            {view.machines.map((m, i) => m.host && m.latest ? (
              <div key={m.host} className="contents">
                <dt className="text-muted">{`${t.machine.lastSeen} · ${labels[i]}`}</dt>
                <dd className="num">
                  {t.dateTime(m.latest.ts)}
                  <span className={isAgentSilent(m.latest.ts, nowMs) ? 'text-warn' : 'text-muted'}>
                    {ago(m.latest.ts)}{isAgentSilent(m.latest.ts, nowMs) ? t.machine.silent : ''}
                  </span>
                </dd>
              </div>
            ) : null)}
            <dt className="text-muted">{t.machine.version}</dt>
            <dd className="num">{agent.version ?? t.machine.versionUnknown}</dd>
            <dt className="text-muted">{t.machine.readErrors}</dt>
            <dd className="num">
              {t.machine.last24h(view.unreadable.count)}
              {view.unreadable.count > 0 ? (
                <>
                  <span className="text-warn">{t.machine.readErrorsHint}</span>
                  {' · '}
                  <Link href={logsHref({ q: '', period: '24h', limit: 200, scope: { kind: 'all' }, sinceMs: 0, unreadable: true })} className="underline">
                    {t.machine.seeLogs}
                  </Link>
                </>
              ) : null}
            </dd>
          </dl>
          {view.unreadable.latest.length > 0 ? (
            <div className="mt-4">
              <h3 className="text-sm font-bold text-muted">{t.machine.lastUnreadable}</h3>
              <ol aria-label={t.machine.lastUnreadable} className="max-w-full">
                {view.unreadable.latest.map((u, i) => (
                  <li key={`${u.ts}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-line py-1.5 first:border-t-0">
                    <time dateTime={new Date(u.ts).toISOString()} className="num flex-none text-xs text-muted">{t.dateTime(u.ts)}</time>
                    <span className="num flex-none text-xs text-muted"><span className="sr-only">{t.common.server}</span>#{u.server}</span>
                    <span className="num flex-none text-xs text-warn">{sanitizeLogLine(u.reason)}</span>
                    <span className="num min-w-0 basis-full break-all text-[13px] sm:basis-0 sm:flex-1">{sanitizeLogLine(u.line)}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          </>
        ) : (
          <EmptyState title={t.machine.noAgentTitle} reason={t.machine.noAgent} />
        )}
      </Panel>
    </>
  );
}
