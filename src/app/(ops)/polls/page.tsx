import Link from '@/components/HoverLink';
import { DataTable, td, th } from '@/components/DataTable';
import { EmptyState } from '@/components/EmptyState';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { segClass, segGroup } from '@/components/tab-class';
import { getT } from '@/lib/i18n/server';
import { answersTo, crossVotes, getPollVotes, groupsOf, idsOf, POLL_CUTS } from '@/lib/polls';
import { parseScope, scopeHref } from '@/lib/scope';
import type { SearchParams } from '@/lib/screens/players-params';

export const dynamic = 'force-dynamic';

/** Under this many voters a share says little: the row is dimmed. */
const FEW = 10;

/** The polls of the game's main menu: each answer's share, the same split by kind of player or by another poll, and what players wrote. */
export default async function PollsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const t = await getT();
  const p = t.polls;
  const data = await getPollVotes();
  const poll = data?.polls.find((x) => x.id === sp.poll) ?? data?.polls[0];
  if (!data || !poll) return (
    <>
      <PageHead title={t.screens['/polls']} icon="chart" sub={p.help} />
      <EmptyState title={p.downTitle} reason={p.downReason} />
    </>
  );
  const href = (id: string, by: string) => scopeHref('/polls', new URLSearchParams({ poll: id, by }).toString(), parseScope(sp));
  const votes = data.votes.filter((v) => v.poll === poll.id);
  const others = data.polls.filter((x) => x.id !== poll.id);
  const other = others.find((x) => `poll-${x.id}` === sp.by);
  const cut = POLL_CUTS.find((c) => c === sp.by) ?? POLL_CUTS[0];
  const by = other ? `poll-${other.id}` : cut;
  const groups = other ? answersTo(data, other) : (v: (typeof votes)[number]) => groupsOf(v, cut);
  const rows = crossVotes(votes, groups);
  const known = votes.filter((v) => groups(v).length > 0).length;
  const share = (n: number, of: number) => (of ? Math.round((n * 100) / of) : 0);
  const count = (id: string) => votes.filter((v) => idsOf(v).includes(id)).length;
  const words = votes.filter((v) => v.comment).sort((a, b) => b.at - a.at);
  const left = Date.parse(poll.until) - Date.now();
  const changed = votes.filter((v) => v.changes > 0).length;
  const about = (v: (typeof votes)[number]) => (['hours', 'mode', 'server', 'lang', 'country'] as const).flatMap((c) => groupsOf(v, c)).join(' · ') || p.unknown;
  return (
    <>
      <PageHead title={t.screens['/polls']} icon="chart" sub={p.help}>
        <nav aria-label={p.poll} className="flex flex-wrap items-center gap-2">
          <ul className={segGroup}>
            {data.polls.map((x) => (
              <li key={x.id}><Link href={href(x.id, other ? POLL_CUTS[0] : by)} aria-current={x === poll ? 'page' : undefined} className={segClass(x === poll)} scroll={false}>{x.question}</Link></li>
            ))}
          </ul>
          {/* a file, not a page: no client navigation */}
          <a href="/polls/csv" download className="text-sm underline underline-offset-4">{p.csv}</a>
        </nav>
      </PageHead>
      <Panel id="polls-result" title={p.result} icon="chart" aside={`${poll.many ? `${p.many} · ` : ''}${p.votes(votes.length)} · ${left > 0 ? p.closesIn(t.duration(Math.floor(left / 1000))) : p.closed}${changed ? ` · ${p.changed(changed)}` : ''}`}>
        <ul className="flex flex-col gap-3">
          {poll.answers.map((a) => (
            <li key={a.id} className="flex flex-col gap-1">
              <div className="flex justify-between gap-4"><span>{a.text}</span><span className="num whitespace-nowrap font-bold">{`${share(count(a.id), votes.length)} % · ${t.num(count(a.id))}`}</span></div>
              <div className="h-2 bg-line"><div className="h-full bg-accent" style={{ width: `${share(count(a.id), votes.length)}%` }} /></div>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel id="polls-cross" title={p.cross} icon="players" aside={p.known(known, votes.length)}>
        <nav aria-label={p.cross}>
          <ul className={segGroup}>
            {POLL_CUTS.map((c) => <li key={c}><Link href={href(poll.id, c)} aria-current={by === c ? 'true' : undefined} className={segClass(by === c)} scroll={false}>{p.cuts[c]}</Link></li>)}
            {others.map((x) => <li key={x.id}><Link href={href(poll.id, `poll-${x.id}`)} aria-current={other === x ? 'true' : undefined} className={segClass(other === x)} scroll={false}>{x.question}</Link></li>)}
          </ul>
        </nav>
        <p className="text-sm text-muted">{p.crossNote(FEW)}</p>
        {rows.length === 0 ? <EmptyState title={p.emptyTitle} reason={p.emptyReason} /> : (
          <DataTable label={p.cross} caption={p.cross} min="min-w-[760px]" head={<>
            <th scope="col" className={th}>{other ? other.question : p.cuts[cut]}</th>
            <th scope="col" className={`${th} text-right`}>{p.voters}</th>
            {poll.answers.map((a) => <th key={a.id} scope="col" className={`${th} text-right`}>{a.text}</th>)}
          </>}>
            {rows.map((r) => {
              const top = Math.max(...Object.values(r.counts));
              return (
                <tr key={r.label} className={`border-t border-line ${r.n < FEW ? 'text-muted' : ''}`}>
                  <th scope="row" className="py-2 pr-3 text-left font-normal">{r.label}</th>
                  <td className={`${td} text-right`}>{t.num(r.n)}</td>
                  {poll.answers.map((a) => {
                    const n = r.counts[a.id] ?? 0;
                    return <td key={a.id} title={t.num(n)} className={`${td} text-right ${n > 0 && n === top && r.n >= FEW ? 'font-bold text-accent-bright' : ''}`}>{`${share(n, r.n)} %`}</td>;
                  })}
                </tr>
              );
            })}
          </DataTable>
        )}
      </Panel>
      <Panel id="polls-words" title={p.words} icon="chat" aside={t.num(words.length)}>
        {words.length === 0 ? <EmptyState title={p.wordsEmpty} reason={p.wordsReason} /> : (
          <ul className="flex max-h-[640px] flex-col overflow-auto">
            {words.map((v, i) => (
              <li key={i} className="flex flex-col gap-0.5 border-t border-line py-2.5 first:border-t-0">
                <span className="break-words">{v.comment}</span>
                <span className="num text-sm text-muted">{`${t.common.ago(t.duration(Math.max(0, Math.floor((Date.now() - v.at) / 1000))))} · ${about(v)}`}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
