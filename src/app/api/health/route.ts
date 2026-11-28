import { getDb } from '@/lib/db/instance';

export const dynamic = 'force-dynamic';

/** Public, no data: 200 only when the database can be opened and queried, otherwise 503. */
export function GET() {
  try {
    getDb().prepare('SELECT 1').get();
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
