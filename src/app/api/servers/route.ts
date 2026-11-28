import { z } from 'zod';
import { getDb } from '@/lib/db/instance';
import { REGIONS } from '@/lib/regions';
import { createServer, rotateToken, updateServer } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const region = z.enum(REGIONS.map((r) => r.code) as [string, ...string[]]).nullable();
const id = z.number().int().min(1);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name: z.string().max(200), region }),
  z.object({ action: z.literal('update'), id, name: z.string().max(200).optional(), region: region.optional(), archived: z.boolean().optional() }),
  z.object({ action: z.literal('rotate'), id }),
]);
const err = (status: number, error: string) => Response.json({ error }, { status });
type Region = Parameters<typeof createServer>[1]['region'];

/** Protected by Cloudflare Access in front of the site, like /api/announce. Creates, edits and re-keys the game servers. */
export async function POST(req: Request): Promise<Response> {
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return err(415, 'json expected');
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 8192) return err(413, 'payload too large');
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return err(400, 'invalid body');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return err(400, 'invalid body');
  const b = parsed.data;
  const db = getDb();
  try {
    if (b.action === 'create') return Response.json(createServer(db, { name: b.name, region: b.region as Region }));
    if (b.action === 'rotate') {
      const token = rotateToken(db, b.id);
      return token ? Response.json({ token }) : err(404, 'unknown server');
    }
    const ok = updateServer(db, b.id, { name: b.name, region: b.region as Region | undefined, archived: b.archived }, Date.now());
    return ok ? Response.json({ ok: true }) : err(404, 'unknown server');
  } catch (e) {
    if (e instanceof Error && e.message === 'name') return err(400, 'invalid name');
    throw e;
  }
}
