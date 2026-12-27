import { z } from 'zod';
import { blockCommunity } from '@/lib/community-reports';
import { getDb } from '@/lib/db/instance';
import { readAdminJson } from '@/lib/ingest/http';

export const dynamic = 'force-dynamic';

const schema = z.object({ server: z.string().regex(/^\d{17,20}$/), blocked: z.boolean() });
const err = (status: number, error: string) => Response.json({ error }, { status });

/** Hides a community server that lies, or accepts it again. Protected by Cloudflare Access in front of the site, admins only (auth/role.ts). */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 1024);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  return blockCommunity(getDb(), parsed.data.server, parsed.data.blocked) ? Response.json({ ok: true }) : err(404, 'unknown server');
}
