import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Orchestrator } from '../console/services/orchestrator.service';
import { Registry } from '../console/services/registry.service';
import { WakeService } from '../console/services/wake.service';
import { createWakeServer } from '../console/wake-server';

const servers: http.Server[] = [];

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(() => { for (const server of servers.splice(0)) server.close(); });

/** A paused project `demo`, whose API comes up once it is started. */
async function harness({ paused = true, running = false, start = async () => {} }: { paused?: boolean; running?: boolean; start?: () => Promise<void> } = {}) {
  const state = { running };
  const upstream = await listen(http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({ method: req.method, url: req.url, host: req.headers.host, body }));
  }));
  const starts = vi.fn(async () => { await start(); state.running = true; });
  const wake = new WakeService({
    registry: {
      get: async name => (name === 'demo'
        ? { name, status: state.running ? 'running' : 'stopped', ...(paused && !state.running ? { paused: true as const } : {}) }
        : undefined),
      findHost: async host => (host === 'demo.test' ? { project: 'demo', kind: 'api' } : undefined),
      apiTargets: async () => [upstream],
    },
    orchestrator: { start: starts },
    probe: async () => state.running,
    timings: { timeoutMs: 300, pollMs: 10, retryAfterMs: 10_000 },
  });
  const url = await listen(createWakeServer(wake));
  const request = (path: string, { host = 'demo.test', method = 'GET', body, headers }: { host?: string; method?: string; body?: string; headers?: http.OutgoingHttpHeaders } = {}) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request(`${url}${path}`, { method, headers: { ...headers, host } }, async res => {
        let text = '';
        for await (const chunk of res) text += chunk;
        resolve({ status: res.statusCode!, body: text, headers: res.headers });
      });
      req.on('error', reject);
      req.end(body);
    });
  return { request, starts };
}

describe('a request for a paused project', () => {
  it('starts it once and is answered by it, whole', async () => {
    const { request, starts } = await harness();
    const [first, second] = await Promise.all([
      request('/rest/todos?id=eq.1', { method: 'POST', body: '{"a":1}' }),
      request('/'),
    ]);
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ method: 'POST', url: '/rest/todos?id=eq.1', host: 'demo.test', body: '{"a":1}' });
    expect(second.status).toBe(200);
    expect(starts).toHaveBeenCalledTimes(1);
  });

  it('wakes nothing for a health probe or an admin path', async () => {
    const { request, starts } = await harness();
    expect((await request('/api/health-check')).status).toBe(503);
    expect((await request('/API/admin/users')).status).toBe(403);
    expect(starts).not.toHaveBeenCalled();
  });

  it('does not retry a start that has just failed', async () => {
    const { request, starts } = await harness({ start: async () => { throw new Error('no space left'); } });
    const answers = [await request('/'), await request('/')];
    expect(answers.map(answer => answer.status)).toEqual([503, 503]);
    expect(answers[0].headers['retry-after']).toBe('10');
    expect(answers[0].body).not.toContain('no space left');
    expect(starts).toHaveBeenCalledTimes(1);
  });

  it('tells a websocket client to come back', async () => {
    const { request, starts } = await harness();
    const answer = await request('/ws/', { headers: { connection: 'Upgrade', upgrade: 'websocket' } });
    expect(answer.status).toBe(503);
    expect(starts).toHaveBeenCalledTimes(1);
  });
});

describe('any other request', () => {
  it('is a 404 for an unknown host and for a project its operator stopped', async () => {
    const { request, starts } = await harness({ paused: false });
    expect((await request('/', { host: 'nobody.test' })).status).toBe(404);
    expect((await request('/')).status).toBe(404);
    expect(starts).not.toHaveBeenCalled();
  });

  it('is passed on while Traefik has yet to notice a project that runs', async () => {
    const { request, starts } = await harness({ running: true });
    expect((await request('/')).status).toBe(200);
    expect(starts).not.toHaveBeenCalled();
  });
});

describe('the pause mark', () => {
  function project() {
    const files = new Map([
      ['/p/demo/manifest.json', JSON.stringify({ name: 'demo', domain: 'demo.test' })],
      ['/p/demo/.env.prod', 'EDGE_RUNTIME_TOKEN=x\nPROJECT_DOMAIN=demo.test\nSTORAGE_DOMAIN=files.test\nAPI_HOST_RULE=Host(`demo.test`) || Host(`shop.test`)\n'],
    ]);
    const fsx = {
      readdir: async () => ['demo', 'console-settings.json'],
      readFile: async (file: string) => files.get(file) ?? Promise.reject(new Error('ENOENT')),
      writeFile: async (file: string, data: string) => { files.set(file, data); },
      chmod: async () => {},
      mkdir: async () => undefined,
    } as any;
    const exec = vi.fn(async () => ({ stdout: '', stderr: '' }));
    return {
      orchestrator: new Orchestrator({ composeFile: '/c.yml', projectsDir: '/p' }, fsx, exec),
      registry: new Registry({ projectsDir: '/p' }, fsx, exec),
    };
  }

  it('is left by auto-pause and removed by an operator who stops the project', async () => {
    const { orchestrator, registry } = project();
    expect((await registry.get('demo'))?.paused).toBeUndefined();
    await orchestrator.pause('demo');
    expect(await registry.get('demo')).toMatchObject({ status: 'stopped', paused: true });
    await orchestrator.stop('demo');
    expect((await registry.get('demo'))?.paused).toBeUndefined();
  });

  it('is looked up by every hostname of the project', async () => {
    const { registry } = project();
    expect(await registry.findHost('shop.test')).toEqual({ project: 'demo', kind: 'api' });
    expect(await registry.findHost('files.test')).toEqual({ project: 'demo', kind: 'storage' });
    expect(await registry.findHost('nobody.test')).toBeUndefined();
  });
});
