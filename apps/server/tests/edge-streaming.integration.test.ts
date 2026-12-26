import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { asValue, createContainer } from 'awilix';
import { controller, scopePerRequest } from 'awilix-express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../../packages/client/src';
import container from '../container';
import EdgeInvokeController from '../controllers/edge-invoke.controller';
import { runInSandbox, type EdgeRequestInit, type EdgeResponseSink, type SandboxResult } from '../services/admin/edge-sandbox';

/**
 * What a function sends and receives, over real HTTP and through the real Deno
 * sidecar: bytes that are not text used to come out as replacement characters,
 * and a response only left once it was complete.
 */

const functions: Record<string, string> = {
  echo: `export default async (req) => new Response(await req.arrayBuffer(), { headers: { 'content-type': req.headers.get('content-type') ?? 'none' } });`,
  events: `export default () => {
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode('data: first\\n\\n'));
        await new Promise(resolve => setTimeout(resolve, 1500));
        controller.enqueue(encoder.encode('data: last\\n\\n'));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  };`,
  breaks: `export default () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('part')); setTimeout(() => controller.error(new Error('upstream gone')), 200); },
  }));`,
  endless: `export default () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); setInterval(() => {}, 1000); } }));`,
  cookies: `export default () => new Response(null, { status: 204, headers: [['set-cookie', 'a=1'], ['set-cookie', 'b=2']] });`,
  value: `(async () => ({ got: context.n }))()`,
};

// Every byte value, over more than one frame, so none is lost and order holds.
const bytes = Uint8Array.from({ length: 300_000 }, (_, index) => (index * 7 + (index >> 8)) % 256);

const results = new Map<string, SandboxResult>();
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const realResolve = container.resolve.bind(container);
  vi.spyOn(container, 'resolve').mockImplementation(((name: string) =>
    name === 'EdgeFunctionService' ? { isPublic: async () => true } : realResolve(name as never)) as never);

  const EdgeFunctionService = {
    invokeRoute: async (route: string, context: Record<string, unknown>, request: EdgeRequestInit, sink: EdgeResponseSink) => {
      const result = await runInSandbox(functions[route], context, {}, { request, sink, limits: { memoryLimitMb: 128, timeoutMs: 20_000 } });
      results.set(route, result);
      return result;
    },
  };
  const app = express();
  app.use(scopePerRequest(createContainer().register({ EdgeFunctionService: asValue(EdgeFunctionService) })));
  app.use(controller([EdgeInvokeController]));
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise(resolve => server.close(resolve));
});

const invoke = (route: string, init: RequestInit = {}) => fetch(`${baseUrl}/api/edge/${route}`, { method: 'POST', ...init });

describe('edge function bodies', () => {
  it('carries bytes both ways untouched', async () => {
    const response = await invoke('echo', { body: bytes, headers: { 'content-type': 'image/png' } });
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  }, 30_000);

  it('hands over a body of any type as it was sent', async () => {
    const response = await invoke('echo', { body: 'plain é', headers: { 'content-type': 'text/plain' } });
    expect(await response.text()).toBe('plain é');
  }, 30_000);

  it('still fills context, and wraps a plain value, for expression functions', async () => {
    const response = await invoke('value', { body: '{"n":3}', headers: { 'content-type': 'application/json' } });
    expect(await response.json()).toMatchObject({ data: { value: { got: 3 } } });
  }, 30_000);

  it('keeps every cookie, and an empty body', async () => {
    const response = await invoke('cookies');
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  }, 30_000);
});

describe('edge function streaming', () => {
  it('delivers a piece as soon as the function produces it', async () => {
    const response = await invoke('events');
    const reader = response.body!.getReader();
    const first = await reader.read();
    const receivedAt = Date.now();
    expect(Buffer.from(first.value!).toString()).toBe('data: first\n\n');
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('data: last\n\n');
    expect(Date.now() - receivedAt).toBeGreaterThan(1000);
    expect((await reader.read()).done).toBe(true);
  }, 30_000);

  it('cuts the connection when the function fails half-way, so a part never passes for the whole', async () => {
    const response = await invoke('breaks');
    await expect(response.text()).rejects.toThrow();
    expect(results.get('breaks')?.error).toBe('upstream gone');
  }, 30_000);

  it('stops the function when the client leaves', async () => {
    const abort = new AbortController();
    const response = await invoke('endless', { signal: abort.signal });
    await response.body!.getReader().read();
    abort.abort();
    // Well under the function's 20 s budget.
    await vi.waitFor(() => expect(results.get('endless')?.error).toMatch(/client closed/), { timeout: 5_000 });
  }, 30_000);
});

describe('client.functions.invoke', () => {
  const client = () => createClient(baseUrl, 'mb_publishable_test');

  it('sends a file and gets one back', async () => {
    const { data, error } = await client().functions.invoke<Blob, Blob>('echo', { body: new Blob([bytes], { type: 'image/png' }) });
    expect(error).toBeNull();
    expect(data).toBeInstanceOf(Blob);
    expect(Buffer.from(await data!.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  }, 30_000);

  it('hands an event stream over to read as it arrives', async () => {
    const { data } = await client().functions.invoke<Response>('events');
    expect(await data!.text()).toBe('data: first\n\ndata: last\n\n');
  }, 30_000);

  it('returns text as text', async () => {
    const { data } = await client().functions.invoke<string, string>('echo', { body: 'hello' });
    expect(data).toBe('hello');
  }, 30_000);
});
