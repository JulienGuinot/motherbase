import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createRestClient } from '../src/rest.js';

// `@motherbase/client/rest` exists so an edge function can query tables
// without loading Better Auth: the full client's npm graph alone took a
// function past its 128 MB deploy check.

const here = dirname(fileURLToPath(import.meta.url));

/** Every module `src/rest.ts` reaches at runtime (type-only imports erased). */
function runtimeGraph(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)) {
      const specifier = match[1];
      if (specifier.startsWith('.')) visit(resolve(dirname(file), specifier.replace(/\.js$/, '.ts')));
      else packages.add(specifier);
    }
  };
  visit(entry);
  return { files, packages };
}

describe('@motherbase/client/rest', () => {
  it('reaches no package but the contracts', () => {
    const { packages } = runtimeGraph(resolve(here, '../src/rest.ts'));
    expect([...packages]).toEqual(['@motherbase/contracts']);
  });

  it('sends the key and the given token, and parses rows', async () => {
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify([{ id: 1, title: 'a' }]), { status: 200, headers: { 'content-type': 'application/json' } }));
    const db = createRestClient('https://api.example.com', 'mb_publishable_x', {
      accessToken: 'caller-token',
      fetch: fetchSpy as unknown as typeof fetch,
    });

    const { data, error } = await db.from<{ id: number; title: string }>('notes').select('id,title').eq('id', 1);

    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1, title: 'a' }]);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.example.com/rest/v1/notes?select=id%2Ctitle&id=eq.1');
    expect(init.headers).toMatchObject({ apikey: 'mb_publishable_x', Authorization: 'Bearer caller-token' });
  });

  it('calls a function over rpc', async () => {
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) => new Response('3', { status: 200 }));
    const db = createRestClient('https://api.example.com', 'mb_secret_x', { fetch: fetchSpy as unknown as typeof fetch });
    const { data } = await db.rpc('count_notes', { since: '2026-01-01' });
    expect(data).toBe(3);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.example.com/rest/v1/rpc/count_notes');
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1].body))).toEqual({ since: '2026-01-01' });
  });
});
