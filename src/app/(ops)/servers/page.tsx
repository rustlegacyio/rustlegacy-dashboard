import { ServersAdmin } from '@/components/ServersAdmin';
import { wipeText } from '@/components/ServerStates';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { namedByGame, pickerServers } from '@/lib/live-data';
import { getAccess } from '@/lib/queries/access';
import { listServers } from '@/lib/servers';

export const dynamic = 'force-dynamic';

/** Gestion: every server of the fleet by region (the header scope does not apply here). */
export default async function ServersPage() {
  const db = getDb();
  const nowMs = Date.now();
  const t = await getT();
  const active = pickerServers(db, nowMs).map((s) => ({
    ...s, wipe: wipeText({ server: s.id, ...s }, nowMs, t), access: getAccess(db, s.id, nowMs), namedByGame: namedByGame(db, s.id),
  }));
  const archived = listServers(db).filter((s) => s.archivedAt !== null);
  return <ServersAdmin servers={active} archived={archived} nowMs={nowMs} />;
}
