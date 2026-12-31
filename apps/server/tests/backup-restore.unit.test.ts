import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { dropStatements, restoreDump, withoutCron } from '../services/admin/backup-restore';

it('preserves the live restore result when staging cleanup fails', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-cleanup-'));
  const source = path.join(dir, 'seed.sql');
  const result = { stdout: 'done', stderr: '' };
  const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('busy'));
  try {
    await fs.writeFile(source, 'SELECT 1;');
    await expect(restoreDump(source, 'postgresql://localhost/app', async () => result)).resolves.toBe(result);
    expect(remove).toHaveBeenCalledOnce();
  } finally {
    remove.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function filter(sql: string, chunkSize: number): Promise<string> {
  async function* chunks() {
    const bytes = Buffer.from(sql);
    for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i, i + chunkSize);
  }
  const kept: Buffer[] = [];
  for await (const chunk of withoutCron(chunks())) kept.push(chunk);
  return Buffer.concat(kept).toString();
}

describe('withoutCron', () => {
  const longRow = `1\t${'x'.repeat(5_000)}\n`;
  const kept = [
    'CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;\n',
    'CREATE TABLE public.acorn (id int);\n',
    'COPY public.notes (id, body) FROM stdin;\n',
    longRow,
    // Data, however much it looks like a statement.
    'CREATE EXTENSION IF NOT EXISTS pg_cron\n',
    '\\.\n',
    'SELECT 1;\n',
  ];
  const removed = [
    'CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;\n',
    "COMMENT ON EXTENSION pg_cron IS 'Job scheduler for PostgreSQL';\n",
    'COPY cron.job (jobid, schedule, command) FROM stdin;\n1\t* * * * *\tSELECT 1\n\\.\n',
    "SELECT pg_catalog.setval('cron.jobid_seq', 1, true);\n",
    'GRANT USAGE ON SCHEMA cron TO service_role;\n',
    'REVOKE ALL ON FUNCTION cron.schedule(schedule text, command text) FROM PUBLIC;\n',
  ];
  const dump = [removed[0], removed[1], ...kept.slice(0, 2), removed[2], ...kept.slice(2), ...removed.slice(3)].join('');

  // 1 splits every token across chunks, 7 and 1000 split lines, 1 MB splits nothing.
  it.each([1, 7, 1_000, 1_000_000])('drops pg_cron and nothing else, in chunks of %i bytes', async size => {
    expect(await filter(dump, size)).toBe(kept.join(''));
  });
});

describe('dropStatements', () => {
  it('stops at the first object the dump creates', () => {
    const sql = dropStatements(
      [
        '--', '-- PostgreSQL database dump', '--', '', '\\restrict abc', '',
        'SET statement_timeout = 0;', 'SET transaction_timeout = 0;', '',
        'DROP TABLE IF EXISTS public.a;', 'DROP SCHEMA IF EXISTS auth;', '--',
        '-- Name: auth; Type: SCHEMA; Schema: -; Owner: -', '--', '', 'CREATE SCHEMA auth;',
      ].join('\n')
    );
    expect(sql).toContain('DROP TABLE IF EXISTS public.a;\nDROP SCHEMA IF EXISTS auth;');
    expect(sql).not.toMatch(/CREATE|restrict|transaction_timeout/);
  });
});

describe('withoutBlobTransactions', () => {
  it('removes the transaction pg_dump puts around large objects, wherever chunks are cut', async () => {
    const { withoutBlobTransactions } = await import('../services/admin/backup-restore');
    const dump = "COPY t FROM stdin;\nBEGIN;\nCOMMIT;\n\\.\n\nBEGIN;\n\nSELECT pg_catalog.lo_open('1', 131072);\nSELECT pg_catalog.lo_close(0);\n\nCOMMIT;\n\n-- end\n";
    const expected = dump.replace("BEGIN;\n\nSELECT", "      \n\nSELECT").replace('lo_close(0);\n\nCOMMIT;', 'lo_close(0);\n\n       ');
    for (const size of [1, 7, 64, dump.length]) {
      const source = (async function* () {
        for (let i = 0; i < dump.length; i += size) yield Buffer.from(dump.slice(i, i + size));
      })();
      const out: Buffer[] = [];
      for await (const part of withoutBlobTransactions(source)) out.push(part);
      expect(Buffer.concat(out).toString()).toBe(expected);
    }
  });
});
