import { ServersAdmin } from '@/components/ServersAdmin';
import { wipeText } from '@/components/ServerStates';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { pickerServers } from '@/lib/live-data';
import { listServers } from '@/lib/servers';
import { listCommunity } from '@/lib/telemetry';

export const dynamic = 'force-dynamic';

/** Gestion: every server of the fleet by region (the header scope does not apply here). */
export default async function ServersPage() {
  const db = getDb();
  const nowMs = Date.now();
  const t = await getT();
  const active = pickerServers(db, nowMs).map((s) => ({ ...s, wipe: wipeText({ server: s.id, ...s }, nowMs, t) }));
  const archived = listServers(db).filter((s) => s.archivedAt !== null);
  const community = process.env.TELEMETRY_ENABLED === '1' ? listCommunity(db, nowMs) : null;
  return <ServersAdmin servers={active} archived={archived} community={community} nowMs={nowMs} />;
}
