import { PageHead } from '@/components/PageHead';
import { LogViewer } from '@/components/LogViewer';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { LOG_LINE_MAX, searchLogs } from '@/lib/queries/logs';
import { parseLogsParams } from '@/lib/screens/logs-params';
import type { SearchParams } from '@/lib/screens/players-params';
import { scopeServers } from '@/lib/scope';
import { listServers } from '@/lib/servers';

export const dynamic = 'force-dynamic';

export default async function LogsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parseLogsParams(await searchParams, Date.now());
  const lines = searchLogs(getDb(), { q: params.q, servers: scopeServers(params.scope, listServers(getDb())), sinceMs: params.sinceMs, limit: params.limit, unreadableOnly: params.unreadable, maxLineChars: LOG_LINE_MAX });
  const t = await getT();
  return (
    <>
      <PageHead title={t.screens['/logs']} icon="logs" />
      <LogViewer lines={lines} params={params} t={t} />
    </>
  );
}
