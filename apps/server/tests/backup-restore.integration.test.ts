import { execFileSync, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BackupService } from '../services/admin/backup.service';

// The restore drill: what an operator does the day they lose data. It replaces
// a whole database, so this file migrates one of its own and points the service
// at it before loading it (DATABASE_URL and BACKUP_DIR are read at import).

const base = new URL(process.env.DATABASE_URL!);
const dbName = `mb_restore_${randomBytes(4).toString('hex')}`;
const url = new URL(base);
url.pathname = `/${dbName}`;

let dir: string;
let backups: BackupService;

async function sql<T = any>(statement: string, database = url.toString()): Promise<T[]> {
  const client = new Client({ connectionString: database });
  await client.connect();
  try {
    return (await client.query(statement)).rows ?? [];
  } finally {
    await client.end();
  }
}

const restore = (file: string) => backups.restoreDatabase({ file, confirm: 'RESTORE' });
const notes = async () => (await sql<{ body: string }>('SELECT body FROM public.notes ORDER BY 1')).map(row => row.body);
const scratchDatabases = () => sql(`SELECT datname FROM pg_database WHERE datname LIKE 'mb_validate_%'`);

beforeAll(async () => {
  await sql(`CREATE DATABASE ${dbName}`, base.toString());
  process.env.DATABASE_URL = url.toString();
  execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '..'), env: process.env, stdio: 'ignore' });
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-restore-'));
  process.env.BACKUP_DIR = dir;
  const { BackupService } = await import('../services/admin/backup.service');
  backups = new BackupService({} as any);
}, 120_000);

beforeEach(async () => {
  await sql(`DROP TABLE IF EXISTS public.later, public.notes;
    CREATE TABLE public.notes (id serial PRIMARY KEY, body text NOT NULL);
    ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
    CREATE POLICY readable ON public.notes FOR SELECT TO anon USING (true);
    GRANT SELECT ON public.notes TO anon;
    INSERT INTO public.notes (body) VALUES ('kept'), ('back\\slash'), ('accentué');`);
});

afterAll(async () => {
  await sql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`, base.toString());
  await fs.rm(dir, { recursive: true, force: true });
});

describe('restoring a backup of this project', { timeout: 30_000 }, () => {
  it('brings a populated database back to exactly what was saved', async () => {
    const { file } = await backups.backupDatabase();
    const bytes = await fs.readFile(file.path);
    // Lost rows, a new table pointing at a restored one, and a dropped policy.
    await sql(`DELETE FROM public.notes; INSERT INTO public.notes (body) VALUES ('after the backup');
      CREATE TABLE public.later (note int REFERENCES public.notes (id));
      DROP POLICY readable ON public.notes;`);

    await restore(file.name);

    expect(await notes()).toEqual(['accentué', 'back\\slash', 'kept']);
    expect(await sql(`SELECT to_regclass('public.later') AS later`)).toEqual([{ later: null }]);
    expect(await sql(`SELECT policyname FROM pg_policies WHERE tablename = 'notes'`)).toEqual([{ policyname: 'readable' }]);
    expect(await sql(`SELECT has_table_privilege('anon', 'public.notes', 'SELECT') AS anon`)).toEqual([{ anon: true }]);
    expect(await fs.readFile(file.path)).toEqual(bytes); // the backup itself is never rewritten
    expect(await scratchDatabases()).toEqual([]);
    expect((await fs.readdir(dir)).filter(name => name.startsWith('.restore-'))).toEqual([]);
  });

  it('saves the database it replaces, so restoring the wrong file can be undone', async () => {
    const { file } = await backups.backupDatabase('older.sql');
    await sql(`INSERT INTO public.notes (body) VALUES ('newer')`);
    await restore(file.name);
    expect(await notes()).not.toContain('newer');

    const before = (await backups.list()).find(row => row.name.startsWith('motherbase-before-restore-'))!;
    await restore(before.name);
    expect(await notes()).toContain('newer');
  });

  it.each([
    ['an error half way', (dump: string) => dump.replace(/^ALTER TABLE ONLY/m, 'SELECT 1/0;\n$&')],
    ['a COMMIT of its own', (dump: string) => dump.replace(/^ALTER TABLE ONLY/m, 'COMMIT;\n$&')],
    ['a truncated file', (dump: string) => dump.slice(0, dump.length / 2)],
    ['a psql command', (dump: string) => dump.replace(/^ALTER TABLE ONLY/m, '\\! touch /tmp/never\n$&')],
  ])('changes nothing when the dump has %s', async (_label, damage) => {
    const { file } = await backups.backupDatabase('damaged.sql');
    await fs.writeFile(file.path, damage(await fs.readFile(file.path, 'utf8')));
    await sql(`INSERT INTO public.notes (body) VALUES ('live')`);

    await expect(restore(file.name)).rejects.toThrow();

    expect(await notes()).toContain('live');
    expect(await scratchDatabases()).toEqual([]);
  });

  it('rolls back when the connection is lost while the live database is being replaced', async () => {
    const { file } = await backups.backupDatabase('interrupted.sql');
    // Valid in the rehearsal, slow enough on the live database to be cut off.
    const slow = `DO $$ BEGIN IF current_database() = '${dbName}' THEN PERFORM pg_sleep(20); END IF; END $$;`;
    await fs.writeFile(file.path, (await fs.readFile(file.path, 'utf8')).replace(/^ALTER TABLE ONLY/m, line => `${slow}\n${line}`));
    await sql(`INSERT INTO public.notes (body) VALUES ('live')`);

    const attempt = expect(restore(file.name)).rejects.toThrow(/psql/);
    await expect
      .poll(() => sql(`SELECT pg_terminate_backend(pid) AS cut FROM pg_stat_activity
        WHERE datname = '${dbName}' AND query LIKE 'DO $$%pg_sleep%' AND pid <> pg_backend_pid()`, base.toString()),
      { timeout: 10_000, interval: 100 })
      .toEqual([{ cut: true }]);
    await attempt;

    expect(await notes()).toContain('live');
  });

  it('applies a script that is not a whole project on top of what is there', async () => {
    await fs.writeFile(path.join(dir, 'seed.sql'), `INSERT INTO public.notes (body) VALUES ('seeded');`);
    await restore('seed.sql');
    expect(await notes()).toEqual(['accentué', 'back\\slash', 'kept', 'seeded']);

    await fs.writeFile(path.join(dir, 'seed.sql'), `INSERT INTO public.notes (body) VALUES ('half'); SELECT 1/0;`);
    await expect(restore('seed.sql')).rejects.toThrow(/division by zero/);
    expect(await notes()).not.toContain('half');
  });

  it('refuses a script with a transaction of its own, which would commit half of it', async () => {
    await fs.writeFile(path.join(dir, 'seed.sql'), "BEGIN;\nINSERT INTO public.notes (body) VALUES ('half');\nCOMMIT;\nSELECT 1/0;\n");
    await expect(restore('seed.sql')).rejects.toMatchObject({ statusCode: 400 });
    expect(await notes()).toHaveLength(3);
  });

  it('never takes a dump of public alone for the whole project', async () => {
    await backups.backupDatabase('whole.sql');
    const whole = await fs.readFile(path.join(dir, 'whole.sql'), 'utf8');
    const publicOnly = whole.replace(/^CREATE SCHEMA (?!public).*$/gm, '');
    await fs.writeFile(path.join(dir, 'public.sql'), publicOnly);
    await expect(restore('public.sql')).rejects.toThrow();
    expect(await sql(`SELECT 1 FROM pg_namespace WHERE nspname IN ('auth', 'storage', 'platform')`)).toHaveLength(3);
  });

  it('refuses a final transaction command followed by a comment without a newline', async () => {
    await fs.writeFile(path.join(dir, 'seed.sql'), "INSERT INTO public.notes (body) VALUES ('half'); COMMIT -- done");
    await expect(restore('seed.sql')).rejects.toMatchObject({ statusCode: 400 });
    expect(await notes()).not.toContain('half');
  });

  it('restores large objects over the ones already there', async () => {
    const [{ oid }] = await sql<{ oid: number }>(`SELECT lo_from_bytea(0, 'before') AS oid`);
    await backups.backupDatabase('lo.sql');
    await sql(`SELECT lo_put(${oid}, 0, 'after!')`);
    await restore('lo.sql');
    expect(await sql(`SELECT convert_from(lo_get(${oid}), 'UTF8') AS body`)).toEqual([{ body: 'before' }]);
    await sql(`SELECT lo_unlink(${oid})`);
  });

  it('sweeps the disposable database of a restore that did not survive', async () => {
    await sql(`CREATE DATABASE mb_validate_${'0'.repeat(32)}`, base.toString());
    await backups.removeAbandonedFiles();
    expect(await scratchDatabases()).toEqual([]);
  });

  it('restores a pg_dump 17 preamble, which Postgres 16 does not know', async () => {
    const { file } = await backups.backupDatabase('from-17.sql');
    await fs.writeFile(file.path, (await fs.readFile(file.path, 'utf8')).replace(/^SET lock_timeout/m, 'SET transaction_timeout = 0;\n$&'));
    await restore(file.name);
    expect(await notes()).toHaveLength(3);
  });
});

// pg_cron can only exist in the database `cron.database_name` names, so this one
// needs that database: the one from DATABASE_URL, where other test files are
// working. The dump is loaded into the scratch database only.
describe('rehearsing a dump of a project that uses pg_cron', () => {
  it('does not require pg_cron in the disposable database', async ({ skip }) => {
    const [cron] = await sql(`SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'`, base.toString());
    if (!cron) return skip();
    const { withoutCron } = await import('../services/admin/backup-restore');
    const bin = process.env.PG_BIN_DIR ? path.join(process.env.PG_BIN_DIR, 'pg_dump') : 'pg_dump';
    const source = new URL(base);
    source.search = '';
    const dump = execFileSync(bin, ['--dbname', source.toString(), '--no-owner'], { maxBuffer: 1 << 28 });
    const kept: Buffer[] = [];
    for await (const chunk of withoutCron((async function* () { yield dump; })())) kept.push(chunk);
    expect(dump.toString()).toContain('CREATE EXTENSION IF NOT EXISTS pg_cron');
    expect(Buffer.concat(kept).toString()).not.toMatch(/^(CREATE EXTENSION.*pg_cron|COPY cron\.)/m);
  });
});
