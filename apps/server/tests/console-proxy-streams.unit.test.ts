import http, { type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateUpstream, proxyRouter } from '../console/routes/proxy.routes';

// Real sockets: what matters is what happens to one side when the other goes.
const servers: http.Server[] = [];
const listen = async (handler: RequestListener) => {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterEach(() => {
  invalidateUpstream('p');
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

async function consoleInFrontOf(project: RequestListener) {
  const target = await listen(project);
  const app = express().use('/api', proxyRouter({
    registry: { apiTarget: async () => target, get: async () => ({ id: 'p' }), platformToken: async () => 't' },
    requireSession: (_req: unknown, _res: unknown, next: () => void) => next(),
    probe: async () => true,
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return `${await listen(app)}/api/projects/p/edge/f`;
}

describe('the console proxy', () => {
  it('ends the project request when the browser leaves', async () => {
    let closed = false;
    const url = await consoleInFrontOf((_req, res) => {
      res.on('close', () => (closed = true));
      res.write('first');
    });
    const leave = new AbortController();
    const answer = await fetch(url, { signal: leave.signal });
    expect(answer.status).toBe(200);
    await answer.body!.getReader().read();
    leave.abort();
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it('fails the download when the project cuts it short', async () => {
    let interrupt!: () => void;
    const url = await consoleInFrontOf((_req, res) => {
      interrupt = () => res.destroy();
      res.write('first');
    });
    const answer = await fetch(url);
    expect(answer.status).toBe(200);
    interrupt();
    await expect(answer.text()).rejects.toThrow();
  });

  it('gives a project page an origin of its own, and no say over the console cookies', async () => {
    const url = await consoleInFrontOf((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Set-Cookie': '__Host-console.session_token=evil; Path=/; Secure',
        'Content-Security-Policy': "default-src *",
        'Clear-Site-Data': '"cookies"',
      });
      res.end('<script>1</script>');
    });
    const { headers } = await fetch(url);
    expect(headers.get('content-security-policy')).toMatch(/^sandbox (?!.*allow-same-origin)/);
    expect(headers.get('set-cookie')).toBeNull();
    expect(headers.get('clear-site-data')).toBeNull();
  });
});
