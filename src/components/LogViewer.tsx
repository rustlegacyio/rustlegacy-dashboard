import Link from './HoverLink';
import { type LogsParams, logsHref } from '@/lib/screens/logs-params';
import { excerpt, sanitizeLogLine, splitHighlight } from '@/lib/screens/log-text';
import { LOG_LINE_MAX, type LogRow } from '@/lib/queries/logs';
import type { T } from '@/lib/i18n';
import { EmptyState } from './EmptyState';
import { LogsFilters } from './LogsFilters';
import { Panel } from './Panel';
import { scopeShort } from '@/lib/scope';
import { banHref } from '@/lib/moderation-shared';
import { ServerName } from './ServerName';

const FOLD_AT = 240;

function Marked({ text, q }: { text: string; q: string }) {
  return (
    <>
      {splitHighlight(text, q).map((s, i) =>
        s.match ? <mark key={i} className="bg-warn px-0.5 text-bar">{s.text}</mark> : <span key={i}>{s.text}</span>,
      )}
    </>
  );
}

function Truncated({ n, t }: { n: number; t: T }) {
  return <span className="num block text-xs text-warn">{t.logs.truncatedTotal(t.num(n))}</span>;
}

/**
 * The players a line names, at most three: each gets a « Ban… » link that opens their page on the form, with this line as evidence.
 * None on the JSON reports ([Players], [Access], [Structures]...), which name everybody.
 */
const namedIds = (line: string) => (/\] [[{]/.test(line) ? [] : [...new Set(line.match(/\b7656119\d{10}\b/g) ?? [])].slice(0, 3));

function Line({ row, q, t }: { row: LogRow; q: string; t: T }) {
  const text = sanitizeLogLine(row.line);
  const ids = namedIds(row.line);
  const beyond = row.truncated && q !== '' && !splitHighlight(text, q).some((s) => s.match);
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-line py-1.5 first:border-t-0">
      <time dateTime={new Date(row.ts).toISOString()} className="num flex-none text-xs text-muted">{t.logTime(row.ts)}</time>
      <span className="num flex-none text-xs text-muted">
        <span className="sr-only">{t.common.server}</span><ServerName id={row.server} />
      </span>
      {text.length > FOLD_AT || row.truncated ? (
        <details className="group min-w-0 basis-full sm:basis-0 sm:flex-1">
          <summary className="cursor-pointer list-none text-[13px] [&::-webkit-details-marker]:hidden">
            <span className="num group-open:hidden break-all"><Marked text={excerpt(text, q, FOLD_AT)} q={q} /></span>
            {row.truncated ? (
              <span data-truncated="true" className="num ml-2 text-xs text-warn group-open:hidden">
                {t.logs.truncated}<span className="sr-only">{t.logs.truncatedShown(t.num(LOG_LINE_MAX), t.num(row.fullLength))}</span>
              </span>
            ) : null}
            <span className="num ml-2 inline-block py-1 text-text underline group-open:hidden">
              {row.truncated ? t.logs.showFirst(t.num(LOG_LINE_MAX)) : t.logs.showAll}
            </span>
            <span className="num hidden py-1 text-text underline group-open:inline-block">{t.logs.collapse}</span>
          </summary>
          <p className="num whitespace-pre-wrap break-all text-[13px]"><Marked text={text} q={q} /></p>
          {row.truncated ? <Truncated n={row.fullLength} t={t} /> : null}
          {beyond ? <span className="num block text-xs text-warn">{t.logs.beyond}</span> : null}
        </details>
      ) : (
        <span className="num min-w-0 basis-full break-all text-[13px] sm:basis-0 sm:flex-1"><Marked text={text} q={q} /></span>
      )}
      {ids.map((id) => (
        <Link data-admin key={id} href={banHref(id, `log:${row.server}:${row.ts}`)} className="flex-none text-xs font-bold underline underline-offset-2">
          {t.bans.open}<span className="num font-normal text-muted"> …{id.slice(-4)}</span><span className="sr-only"> {id}</span>
        </Link>
      ))}
    </li>
  );
}

export function LogViewer({ lines, params, t }: { lines: LogRow[]; params: LogsParams; t: T }) {
  const reached = lines.length >= params.limit;
  return (
    <>
      <Panel id="log-filter-title" title={t.logs.searchTitle} icon="search">
        <LogsFilters params={params} />
        <p id="log-help" className="text-sm text-muted">{t.logs.help}</p>
      </Panel>

      <Panel
        id="log-lines-title"
        title={t.logs.lines}
        aside={
          <>
            {t.logs.count(lines.length)}
            {params.scope.kind === 'all' ? '' : <> · {params.scope.kind === 'server' ? <ServerName id={params.scope.server} /> : scopeShort(params.scope, t)}</>}
            {params.unreadable ? t.logs.unreadableTag : ''}
            {params.q ? <> · <Link href={logsHref({ ...params, q: '' })} className="underline">{t.logs.clear}</Link></> : null}
          </>
        }
      >
        {lines.length === 0 ? (
          params.q ? (
            <EmptyState title={t.logs.noResultTitle(params.q)} reason={t.logs.noResult} />
          ) : (
            <EmptyState title={t.logs.noneTitle} reason={t.logs.none} />
          )
        ) : (
          <>
            {reached ? <p className="text-sm text-warn">{t.logs.limited(params.limit)}</p> : null}
            <ol aria-label={t.logs.list} className="max-w-full">
              {lines.map((row, i) => <Line key={`${row.ts}-${i}`} row={row} q={params.q} t={t} />)}
            </ol>
          </>
        )}
      </Panel>
    </>
  );
}
