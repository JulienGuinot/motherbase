import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSseChunk, streamChat } from './assistant.api';
import { sessionExpired } from '@/shared/lib/api';

// The stream cannot go through the axios instance (SSE), so it repeats the
// interceptor's refresh-and-replay itself. Stub the two helpers it borrows.
vi.mock('@/shared/lib/api', () => ({
  api: {},
  withProjectPrefix: (url: string) => url,
  sessionExpired: vi.fn(),
}));

describe('parseSseChunk', () => {
  it('splits complete events and keeps the remainder buffered', () => {
    const out = parseSseChunk('data: {"type":"text_delta","text":"a"}\n\ndata: {"ty');
    expect(out.events).toEqual([{ type: 'text_delta', text: 'a' }]);
    expect(out.rest).toBe('data: {"ty');
  });

  it('ignores blank frames and unparseable payloads', () => {
    const out = parseSseChunk('\n\ndata: not json\n\n');
    expect(out.events).toEqual([]);
    expect(out.rest).toBe('');
  });

  it('parses frames delimited with CRLF line endings', () => {
    const out = parseSseChunk('data: {"type":"text_delta","text":"a"}\r\n\r\n');
    expect(out.events).toEqual([{ type: 'text_delta', text: 'a' }]);
    expect(out.rest).toBe('');
  });
});

describe('streamChat', () => {
  // Call counts only: the default implementations above stay in place.
  beforeEach(() => vi.clearAllMocks());

  it('calls back once per event and stops at done', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const enc = new TextEncoder();
        c.enqueue(enc.encode('data: {"type":"thread","threadId":"t1"}\n\n'));
        c.enqueue(enc.encode('data: {"type":"text_delta","text":"hi"}\n\n'));
        c.enqueue(enc.encode('data: {"type":"done","stopReason":"end_turn"}\n\n'));
        c.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body }) as never));

    const seen: unknown[] = [];
    await streamChat({ message: 'hi', context: { project: 'demo', route: '/' } }, e => seen.push(e));

    expect(seen.map((e: any) => e.type)).toEqual(['thread', 'text_delta', 'done']);
    vi.unstubAllGlobals();
  });

  it('surfaces a failed request as an error event', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, text: async () => 'boom' }) as never),
    );

    const seen: any[] = [];
    await streamChat({ message: 'hi', context: { project: 'demo', route: '/' } }, e => seen.push(e));

    expect(seen[0].type).toBe('error');
    expect(seen.at(-1)).toEqual({ type: 'done', stopReason: 'error' });
    vi.unstubAllGlobals();
  });

  it('emits a final frame that arrives with no trailing blank line', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const enc = new TextEncoder();
        c.enqueue(enc.encode('data: {"type":"thread","threadId":"t1"}\n\n'));
        // No trailing "\n\n" after this last frame before the stream closes.
        c.enqueue(enc.encode('data: {"type":"done","stopReason":"end_turn"}'));
        c.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body }) as never));

    const seen: any[] = [];
    await streamChat({ message: 'hi', context: { project: 'demo', route: '/' } }, e => seen.push(e));

    expect(seen.map(e => e.type)).toEqual(['thread', 'done']);
    expect(seen.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
    vi.unstubAllGlobals();
  });

  it('ends quietly on an aborted read: no error event, just done', async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException('The operation was aborted', 'AbortError');
    const fakeReader = { read: vi.fn(async () => { throw abortError; }), releaseLock: vi.fn() };
    const body = { getReader: () => fakeReader };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body }) as never));

    const seen: any[] = [];
    await streamChat(
      { message: 'hi', context: { project: 'demo', route: '/' } },
      e => seen.push(e),
      controller.signal,
    );

    expect(seen).toEqual([{ type: 'done', stopReason: 'aborted' }]);
    expect(fakeReader.releaseLock).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('sends no credential of its own, and signs out on a 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'expired' } as never);
    vi.stubGlobal('fetch', fetchMock);

    const seen: any[] = [];
    await streamChat({ message: 'hi', context: { project: 'demo', route: '/' } }, e => seen.push(e));

    // The session cookie goes with the request; there is no token to attach.
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sessionExpired).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)).toEqual({ type: 'done', stopReason: 'error' });
    vi.unstubAllGlobals();
  });

  it('surfaces a non-abort read failure as error then done, and still releases the reader', async () => {
    const controller = new AbortController();
    const readError = new Error('network reset');
    const fakeReader = { read: vi.fn(async () => { throw readError; }), releaseLock: vi.fn() };
    const body = { getReader: () => fakeReader };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body }) as never));

    const seen: any[] = [];
    await streamChat(
      { message: 'hi', context: { project: 'demo', route: '/' } },
      e => seen.push(e),
      controller.signal,
    );

    expect(seen).toEqual([
      { type: 'error', message: 'network reset' },
      { type: 'done', stopReason: 'error' },
    ]);
    expect(fakeReader.releaseLock).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
