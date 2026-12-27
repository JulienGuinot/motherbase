import { execSync } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackupService } from '../services/admin/backup.service';

/**
 * The restore a project actually needs: its own dump, over its own database,
 * which still holds data and has moved on since. Restoring into an empty
 * database, which is all the release drill did, passes without any of it.
 */
const base = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:55432/app?schema=public';
const dbName = `restore_${randomBytes(6).toString('hex')}`;
const adminUrl = (() => {
  const url = new URL(base);
  url.pathname = '/postgres';
  url.search = '';
  return url.toString();
})();

let prisma: PrismaClient;
let backups: BackupService;
let dir: string;

async function admin(sql: string): Promise<void> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const notes = async () =>
  (await prisma.$queryRawUnsafe<Array<{ body: string }>>('SELECT body FROM public.rst_notes ORDER BY id')).map(r => r.body);

const exists = async (relation: string) =>
  (await prisma.$queryRawUnsafe<Array<{ found: boolean }>>('SELECT to_regclass($1) IS NOT NULL AS found', relation))[0].found;

beforeAll(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(base);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-restore-test-'));
  process.env.BACKUP_DIR = dir;
  execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '..'), env: { ...process.env }, stdio: 'ignore' });

  prisma = (await import('../lib/prisma')).default;
  const service = await import('../services/admin/backup.service');
  backups = new service.BackupService({ prisma } as never);
  for (const statement of [
    `CREATE TYPE public.rst_state AS ENUM ('draft', 'live')`,
    `CREATE TABLE public.rst_notes (id int PRIMARY KEY, body text NOT NULL, state public.rst_state NOT NULL DEFAULT 'draft')`,
    'ALTER TABLE public.rst_notes ENABLE ROW LEVEL SECURITY',
    'CREATE POLICY rst_read ON public.rst_notes FOR SELECT USING (true)',
    `INSERT INTO public.rst_notes VALUES (1, 'first'), (2, 'second')`,
    // pg_dump wraps these in their own BEGIN/COMMIT, which would end the restore's transaction early.
    `SELECT lo_from_bytea(0, 'large object')`,
  ]) await prisma.$executeRawUnsafe(statement);
}, 180_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await fs.rm(dir, { recursive: true, force: true });
});

describe.each([{ clean: false }, { clean: true }])('restore over a live project (clean: $clean)', ({ clean }) => {
  it('brings back the dump, and nothing created since', async () => {
    const dump = await backups.backupDatabase(`dump-${clean}.sql`, { clean });

    await prisma.$executeRawUnsafe('DELETE FROM public.rst_notes WHERE id = 1');
    await prisma.$executeRawUnsafe(`UPDATE public.rst_notes SET body = 'edited' WHERE id = 2`);
    // References an older table, which is what makes the drops of a --clean dump fail.
    await prisma.$executeRawUnsafe('CREATE TABLE public.rst_later (note int REFERENCES public.rst_notes (id))');

    const { safetyBackup } = await backups.restoreDatabase({ file: dump.file.name, confirm: 'RESTORE' });

    expect(await notes()).toEqual(['first', 'second']);
    expect(await exists('public.rst_later')).toBe(false);
    expect(await prisma.user.count()).toBe(0); // platform tables answer too
    const policies = await prisma.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM pg_policies WHERE policyname = 'rst_read'`);
    expect(policies).toHaveLength(1);
    expect(await fs.readFile(path.join(dir, safetyBackup as string), 'utf8')).toContain('rst_later');
  }, 120_000);
});

describe('a restore that cannot finish', () => {
  it('leaves the database as it was', async () => {
    const dump = await backups.backupDatabase('broken.sql');
    await fs.appendFile(dump.file.path, '\nSELECT rst_no_such_function();\n');
    await prisma.$executeRawUnsafe(`INSERT INTO public.rst_notes VALUES (3, 'since')`);

    await expect(backups.restoreDatabase({ file: 'broken.sql', confirm: 'RESTORE' })).rejects.toThrow('rst_no_such_function');
    expect(await notes()).toEqual(['first', 'second', 'since']);
  }, 60_000);

  it('never empties the project for a file that is not a project dump', async () => {
    await fs.writeFile(path.join(dir, 'partial.sql'), 'CREATE TABLE public.rst_extra (id int);');
    await backups.restoreDatabase({ file: 'partial.sql', confirm: 'RESTORE' });
    expect(await exists('public.rst_extra')).toBe(true);
    expect(await notes()).toEqual(['first', 'second', 'since']);
  }, 60_000);
});

describe('verifyBackup', () => {
  const leftovers = async () =>
    prisma.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM pg_database WHERE starts_with(datname, 'motherbase_verify_')`);

  it('restores a dump into a scratch database, and removes it', async () => {
    const dump = await backups.backupDatabase('verify.sql');
    const result = await backups.verifyBackup(dump.file.name);
    expect(result.tables).toBeGreaterThan(10);
    expect(await leftovers()).toEqual([]);
  }, 60_000);

  it('reports a dump that does not load', async () => {
    const dump = await backups.backupDatabase('unusable.sql');
    await fs.truncate(dump.file.path, Math.floor(dump.file.size / 2));
    await expect(backups.verifyBackup(dump.file.name)).rejects.toThrow('psql exited');
    expect(await leftovers()).toEqual([]);
  }, 60_000);
});

describe('cloneStaging', () => {
  it('overwrites a staging database that was cloned before', async () => {
    const staging = `${dbName}_staging`;
    await admin(`CREATE DATABASE "${staging}"`);
    const url = new URL(base);
    url.pathname = `/${staging}`;
    try {
      await backups.cloneStaging({ targetDatabaseUrl: url.toString(), confirm: 'CLONE' });
      await prisma.$executeRawUnsafe(`INSERT INTO public.rst_notes VALUES (4, 'newer')`);
      await backups.cloneStaging({ targetDatabaseUrl: url.toString(), confirm: 'CLONE' });

      url.search = '';
      const client = new Client({ connectionString: url.toString() });
      await client.connect();
      const { rows } = await client.query('SELECT body FROM public.rst_notes ORDER BY id');
      await client.end();
      expect(rows.map(row => row.body)).toEqual(['first', 'second', 'since', 'newer']);
    } finally {
      await admin(`DROP DATABASE IF EXISTS "${staging}" WITH (FORCE)`);
    }
  }, 60_000);
});
