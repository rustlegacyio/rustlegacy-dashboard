import { publish } from '../bus';
import { parseLine } from '../parse/line';
import type { IngestBody } from './apply';

const SNAPSHOT_TYPES = new Set(['stats', 'players', 'bots']);

/** Reads the body with a running byte count; returns null (and cancels the stream) once it exceeds the limit. */
export async function readLimited(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** JSON body of an ingest request, bounded in bytes (Content-Length first, then the running count). */
export async function readJsonBody(req: Request, maxBytes: number): Promise<{ ok: true; json: unknown } | { ok: false; status: 400 | 413 }> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413 };
  let bytes: Uint8Array | null;
  try {
    bytes = await readLimited(req, maxBytes);
  } catch {
    return { ok: false, status: 400 };
  }
  if (bytes === null) return { ok: false, status: 413 };
  try {
    return { ok: true, json: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, status: 400 };
  }
}

/**
 * JSON body of an admin route (the dashboard's own pages, behind Cloudflare Access), or the error response to send.
 * A browser request sent by another site is refused (403): Sec-Fetch-Site, or Origin when an old browser sends no
 * Sec-Fetch-Site. A request with neither header (curl, tests) is not a cross-site browser request and goes on.
 * The exact JSON media type is required: « text/plain;application/json » is a simple type, sent cross-site without a preflight.
 */
export async function readAdminJson(req: Request, maxBytes: number): Promise<{ ok: true; json: unknown } | { ok: false; res: Response }> {
  const fail = (status: number, error: string) => ({ ok: false as const, res: Response.json({ error }, { status }) });
  const site = req.headers.get('sec-fetch-site');
  const origin = req.headers.get('origin');
  if (site !== null ? site !== 'same-origin' && site !== 'none' : origin !== null && !sameHost(origin, req)) {
    return fail(403, 'cross-site request');
  }
  if ((req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') return fail(415, 'json expected');
  const read = await readJsonBody(req, maxBytes);
  if (!read.ok) return fail(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  return read;
}

function sameHost(origin: string, req: Request): boolean {
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false; // « null » (sandboxed frame, file://) or garbage
  }
}

/** Tells the open pages (SSE) what a batch brought: activity pings, and fresh snapshots. */
export function publishBatch(body: IngestBody, result: { accepted: number; ignored: number }): void {
  // shortcut: lists every activity line of the batch, re-sent duplicates included; fine for the header pings, not for counting.
  const activity = result.accepted
    ? body.batch.flatMap((l) => {
        const p = parseLine(l.line);
        return p.type === 'activity' ? [{ kind: p.kind, server: l.server }] : [];
      }).slice(-20)
    : [];
  publish('events', { accepted: result.accepted, ignored: result.ignored, activity });
  if (body.machine || body.batch.some((l) => SNAPSHOT_TYPES.has(parseLine(l.line).type))) {
    publish('snapshots', { machine: !!body.machine });
  }
}
