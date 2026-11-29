import type { T } from '@/lib/i18n';
import type { CommunityTotal } from '@/lib/screens/community-view';
import type { CommunityServer } from '@/lib/telemetry';
import { Panel } from './Panel';

const dash = '—';
const num = (v: number | null | undefined) => (v === null || v === undefined ? dash : String(Math.round(v)));

function Row({ c, nowMs, t }: { c: CommunityServer; nowMs: number; t: T }) {
  return (
    <li className={`num flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line py-3 text-sm first:border-t-0 ${c.online ? '' : 'text-muted'}`}>
      <span className={`font-sans text-base ${c.online ? 'text-text' : ''}`}>{c.name}</span>
      {/* an offline server's last count is stale: only its slots */}
      <span>{t.admin.players(`${c.online ? c.players : dash}${c.slots !== null ? `/${c.slots}` : ''}`)}</span>
      <span className="text-muted">{`v${c.gameVersion}`}</span>
      <span>{t.community.ping(num(c.net?.pingP50), num(c.net?.pingP95))}</span>
      <span>{t.community.frame(num(c.perf?.maxMs))}</span>
      <span>{c.net ? `${num(c.net.outKbps)} kB/s` : dash}</span>
      <span className="text-muted">
        {c.online ? '' : `${t.community.offline} · `}
        {t.community.seen(t.duration(Math.max(0, nowMs - c.lastSeen) / 1000))}
      </span>
    </li>
  );
}

/** One group of the Community page (official, dedicated or lobbies): its online total, the servers online, then those seen
 * in 24 h but offline, folded. */
export function CommunityList({ id, title, note, list, total, nowMs, t }: {
  id: string; title: string; note?: string; list: CommunityServer[]; total: CommunityTotal; nowMs: number; t: T;
}) {
  const on = list.filter((c) => c.online);
  const off = list.filter((c) => !c.online);
  return (
    <Panel id={id} title={title} icon="agent" aside={t.community.total(total.servers, total.players)}>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {list.length ? (
        <>
          {on.length ? <ul>{on.map((c) => <Row key={c.installId} c={c} nowMs={nowMs} t={t} />)}</ul> : null}
          {off.length ? (
            <details className={on.length ? 'border-t border-line pt-3' : ''}>
              <summary className="cursor-pointer text-sm font-bold text-muted first-letter:uppercase hover:text-text">{`${t.community.offline} (${off.length})`}</summary>
              <ul className="mt-1">{off.map((c) => <Row key={c.installId} c={c} nowMs={nowMs} t={t} />)}</ul>
            </details>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-muted">{t.community.empty}</p>
      )}
    </Panel>
  );
}
