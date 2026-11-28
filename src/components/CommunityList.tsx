import type { T } from '@/lib/i18n';
import type { CommunityTotal } from '@/lib/screens/community-view';
import type { CommunityServer } from '@/lib/telemetry';
import { Panel } from './Panel';

const dash = '—';
const num = (v: number | null | undefined) => (v === null || v === undefined ? dash : String(Math.round(v)));

/** One group of the Community page (official, dedicated or lobbies): its online total, then one line per server seen in 24 h. */
export function CommunityList({ id, title, note, list, total, nowMs, t }: {
  id: string; title: string; note?: string; list: CommunityServer[]; total: CommunityTotal; nowMs: number; t: T;
}) {
  return (
    <Panel id={id} title={title} icon="agent" aside={t.community.total(total.servers, total.players)}>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {list.length ? (
        <ul>
          {list.map((c) => (
            <li
              key={c.installId}
              className={`num flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line py-3 text-sm first:border-t-0 ${c.online ? '' : 'text-muted'}`}
            >
              <span className={`font-sans text-base ${c.online ? 'text-text' : ''}`}>{c.name}</span>
              <span>{t.admin.players(c.slots !== null ? `${c.players}/${c.slots}` : String(c.players))}</span>
              <span className="text-muted">{`v${c.gameVersion}`}</span>
              <span>{t.community.ping(num(c.net?.pingP50), num(c.net?.pingP95))}</span>
              <span>{t.community.frame(num(c.perf?.maxMs))}</span>
              <span>{c.net ? `${num(c.net.outKbps)} kB/s` : dash}</span>
              <span className="text-muted">
                {c.online ? '' : `${t.community.offline} · `}
                {t.community.seen(t.duration(Math.max(0, nowMs - c.lastSeen) / 1000))}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t.community.empty}</p>
      )}
    </Panel>
  );
}
