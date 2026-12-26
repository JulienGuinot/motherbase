import { beforeEach, describe, expect, it, vi } from 'vitest';

const { row } = vi.hoisted(() => ({ row: { current: null as Record<string, unknown> | null } }));

vi.mock('../lib/prisma', () => ({
  default: {
    gitRepoLink: {
      findUnique: vi.fn(async () => row.current),
      update: vi.fn(async ({ data }: { data: object }) => (row.current = { ...row.current, ...data })),
    },
    schemaMigration: { findMany: vi.fn(async () => [{ version: '1', name: 'init' }]) },
  },
}));
vi.mock('../helpers/crypto.helper', () => ({
  encryptSecret: (value: string) => value,
  decryptSecret: (value: string) => value,
  isEncryptionConfigured: () => true,
}));
vi.mock('../lib/public-url', () => ({ publicBaseUrl: () => 'https://shop.example.com' }));

import { GitRepoService } from '../services/admin/git/git-repo.service';

/** A GitHub answering from a map of `METHOD path` to JSON body; anything else is a 404. */
function service(github: Record<string, unknown>) {
  const request = vi.fn(async (url: string, init: { method?: string; body?: string }) => {
    const { pathname, search } = new URL(url);
    const body = github[`${init.method ?? 'GET'} ${pathname}${search}`];
    return new Response(JSON.stringify(body ?? { message: 'Not Found' }), { status: body === undefined ? 404 : 200 });
  });
  const git = new GitRepoService({
    OutboundHttpClient: { request },
    SettingsService: {
      get: async () => ({
        clientId: 'id', clientSecret: 'secret', callbackUrl: 'https://console.example.com/studio/git/callback',
      }),
    },
  } as never);
  return { git, request };
}

beforeEach(() => {
  row.current = { id: 'default', accessToken: 'token', accountLogin: 'acme' };
});

describe('GitRepoService', () => {
  it('has GitHub deliver pushes to the project, not to the Console the browser signed in on', async () => {
    const { git, request } = service({
      'GET /repos/acme/app/commits/main': { sha: 'abc' },
      'POST /repos/acme/app/hooks': { id: 7 },
    });
    await git.link({ owner: 'acme', repo: 'app' });

    const hook = request.mock.calls.find(([, init]) => init.method === 'POST')!;
    expect(JSON.parse(hook[1].body!).config.url).toBe('https://shop.example.com/api/git/webhook');
  });

  it('reads what a commit adds without applying it', async () => {
    Object.assign(row.current!, { owner: 'acme', repo: 'app', migrationsPath: 'migrations' });
    const { git } = service({
      'GET /repos/acme/app/contents/migrations?ref=c1': [
        { name: '2_orders.sql', path: 'migrations/2_orders.sql', type: 'file' },
        { name: '1_init.sql', path: 'migrations/1_init.sql', type: 'file' },
      ],
      'GET /repos/acme/app/contents/migrations/2_orders.sql?ref=c1': { content: 'CREATE TABLE orders ();\n-- @down\nDROP TABLE orders;' },
    });
    expect(await git.migrationsAt('Acme/App', 'c1')).toEqual({
      linked: true,
      migrations: [{ version: '2', name: 'orders', upSql: 'CREATE TABLE orders ();', downSql: 'DROP TABLE orders;' }],
    });
    // The stored token reads one repository: the one the operator chose.
    expect(await git.migrationsAt('acme/other', 'c1')).toEqual({ linked: false, migrations: [] });
  });
});
