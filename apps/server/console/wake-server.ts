import http from 'http';
import httpProxy from 'http-proxy';
import type { WakeService } from './services/wake.service';

/** What Traefik refuses from outside on a running project (its `-deny` router). */
const PRIVATE_PATH = /^\/(api\/admin|console|admin|internal)/i;
/** An uptime monitor must not keep a paused project awake. */
const HEALTH_PATH = /^\/api\/health-check\/?(\?|$)/;

function answer(res: http.ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...(status === 503 ? { 'Retry-After': '10' } : {}),
  });
  res.end(JSON.stringify({ success: false, message }));
}

/**
 * Where Traefik sends a request no other router wants: the address of a paused
 * project, or of nothing at all.
 *
 * A server and a port of its own rather than routes of the Console: these
 * requests come from anyone, for hostnames that are not the Console's, and must
 * not reach its session cookies or its API.
 */
export function createWakeServer(wake: Pick<WakeService, 'isPaused' | 'resolve'>): http.Server {
  const proxy = httpProxy.createProxyServer({});

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    const path = req.url ?? '/';
    if (PRIVATE_PATH.test(path)) return answer(res, 403, 'Forbidden');
    if (HEALTH_PATH.test(path) && await wake.isPaused(hostname)) return answer(res, 503, 'This project is paused');

    const outcome = await wake.resolve(hostname);
    if (outcome.kind === 'unknown') return answer(res, 404, 'Not found');
    // A websocket client reconnects by itself, to the project this time.
    if (outcome.kind === 'unavailable' || req.headers.upgrade) return answer(res, 503, 'This project is starting');
    if (res.destroyed) return;
    proxy.web(req, res, { target: outcome.target }, () => answer(res, 503, 'This project is starting'));
  }

  // No 'upgrade' listener: Node then hands a websocket handshake over as a plain request.
  return http.createServer((req, res) => {
    handle(req, res).catch(() => answer(res, 503, 'This project is not available'));
  });
}
