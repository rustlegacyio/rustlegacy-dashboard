import { z } from 'zod';
import { markDelivered, pendingAnnouncements } from '@/lib/announce';
import { checkIngestToken } from '@/lib/auth/ingest-token';
import { getDb } from '@/lib/db/instance';
import { v1ServerIds } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const err = (status: number, error: string) => Response.json({ error }, { status });
const authorized = (req: Request) => checkIngestToken(req.headers.get('authorization'), process.env.INGEST_TOKEN ?? '');

/** The VPS agent polls this (outbound HTTPS only): messages to broadcast, oldest first, for the servers it feeds (no token). */
export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) return err(401, 'unauthorized');
  const db = getDb();
  return Response.json({ announcements: pendingAnnouncements(db, Date.now(), v1ServerIds(db)) });
}

const ackSchema = z.object({ ids: z.array(z.number().int().positive()).max(100) });

/** The agent confirms the messages it wrote to the game console. */
export async function POST(req: Request): Promise<Response> {
  if (!authorized(req)) return err(401, 'unauthorized');
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 8192) return err(413, 'payload too large');
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return err(400, 'invalid body');
  }
  const parsed = ackSchema.safeParse(json);
  if (!parsed.success) return err(400, 'invalid body');
  return Response.json({ delivered: markDelivered(getDb(), parsed.data.ids, Date.now()) });
}
