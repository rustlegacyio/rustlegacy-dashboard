import { subscribe, type Topic } from '@/lib/bus';

export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 25_000;
const TOPICS: Topic[] = ['events', 'snapshots'];

/** Server-sent events: `event: events|snapshots` with a JSON payload, a comment heartbeat every 25 s. */
export async function GET(req: Request): Promise<Response> {
  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let done = false;
      const send = (chunk: string) => {
        if (done) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const unsubs = TOPICS.map((topic) =>
        subscribe(topic, (payload) => send(`event: ${topic}\ndata: ${JSON.stringify(payload ?? null)}\n\n`)),
      );
      const timer = setInterval(() => send(': heartbeat\n\n'), HEARTBEAT_MS);
      cleanup = () => {
        if (done) return;
        done = true;
        clearInterval(timer);
        for (const off of unsubs) off();
        req.signal.removeEventListener('abort', cleanup);
        try {
          controller.close();
        } catch {
          // Already closed by the consumer.
        }
      };
      req.signal.addEventListener('abort', cleanup);
      if (req.signal.aborted) cleanup();
      else send(': connected\n\n');
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
