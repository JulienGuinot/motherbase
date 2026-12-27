import { WorkerPool } from './pool.ts';
import { type EdgeFrame, type EdgeJob, type EdgeResult, parseJob } from './protocol.ts';

const TOKEN_HEADER = 'x-edge-runtime-token';

export interface EdgeRuntimeHandlerOptions {
  pool: WorkerPool;
  token: string;
}

/** HTTP boundary for the private Deno runtime sidecar. */
export function createHandler({ pool, token }: EdgeRuntimeHandlerOptions) {
  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);

    if (pathname === '/health') return Response.json({ ok: true });

    if (pathname !== '/invoke' || request.method !== 'POST') {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }

    if (!timingSafeEqual(request.headers.get(TOKEN_HEADER) ?? '', token)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
      const job = parseJob(await request.json());
      return job.stream ? streamed(pool, job) : Response.json(await pool.run(job));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Response.json({ error: message }, { status: 400 });
    }
  };
}

/** The frames as the function produces them, one JSON line each, then the result. */
function streamed(pool: WorkerPool, job: EdgeJob): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const abandoned = new AbortController();
  // Rejects when the API drops the request, which it does when its client leaves.
  writer.closed.catch(() => abandoned.abort());
  const write = (line: EdgeFrame | EdgeResult) => writer.write(encoder.encode(JSON.stringify(line) + '\n'));

  void pool.run(job, { write, signal: abandoned.signal })
    .then(async (result) => {
      await write(result);
      await writer.close();
    })
    .catch(() => writer.abort().catch(() => {}));
  return new Response(readable, { headers: { 'content-type': 'application/x-ndjson' } });
}

/** Compares every position up to the longest input to avoid early mismatch exits. */
function timingSafeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index++) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }

  return difference === 0;
}

if (import.meta.main) {
  const token = Deno.env.get('EDGE_RUNTIME_TOKEN');
  if (!token) {
    console.error('EDGE_RUNTIME_TOKEN is not set. Set it before starting the edge runtime.');
    Deno.exit(1);
  }

  const port = Number(Deno.env.get('EDGE_RUNTIME_PORT') ?? 9000);
  const pool = new WorkerPool();
  const shutdown = async () => {
    await pool.shutdown();
    Deno.exit(0);
  };

  Deno.addSignalListener('SIGTERM', () => void shutdown());
  Deno.addSignalListener('SIGINT', () => void shutdown());
  Deno.serve({ port, hostname: '0.0.0.0' }, createHandler({ pool, token }));
}
