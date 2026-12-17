import { checkIngestToken } from '@/lib/auth/ingest-token';
import { getDb } from '@/lib/db/instance';
import { readLimited } from '@/lib/ingest/http';
import { kofiSchema, sendToChannel, thankDonor } from '@/lib/kofi';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 65_536; // the donor's message comes along, percent-encoded
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Ko-fi's webhook: a form whose « data » field is JSON. Its verification token is the only proof it comes from Ko-fi (KOFI_TOKEN,
 * constant time; none set = always refused). Under /api/discord, which already bypasses the proxy's login.
 */
export async function POST(req: Request): Promise<Response> {
  const bytes = await readLimited(req, MAX_BYTES).catch(() => new Uint8Array(0));
  if (!bytes) return err(413, 'payload too large');
  let json: unknown;
  try {
    json = JSON.parse(new URLSearchParams(new TextDecoder().decode(bytes)).get('data') ?? '');
  } catch {
    return err(400, 'invalid body');
  }
  const parsed = kofiSchema.safeParse(json);
  if (!parsed.success) return err(400, 'invalid body');
  if (!checkIngestToken(`Bearer ${parsed.data.verification_token}`, process.env.KOFI_TOKEN ?? '')) return err(401, 'unauthorized');
  return (await thankDonor(getDb(), parsed.data, Date.now(), sendToChannel)) ? Response.json({ ok: true }) : err(502, 'discord failed');
}
