import { publish } from '../bus';
import { parseLine } from '../parse/line';
import type { IngestBody } from './apply';

const SNAPSHOT_TYPES = new Set(['stats', 'players', 'bots']);

/** Reads the body with a running byte count; returns null (and cancels the stream) once it exceeds the limit. */
async function readLimited(req: Request, maxBytes: number): Promise<Uint8Array | null> {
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
