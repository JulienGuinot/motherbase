import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BACKUP_ENV_KEYS, parseDestination, ServerBackupService } from '../console/services/server-backup.service';
import { BackupRemote, backupS3Client } from '../services/admin/backup-remote';

const s3 = { endpoint: process.env.S3_ENDPOINT || 'http://localhost:59000', region: 'us-east-1', accessKeyId: 'minioadmin' };
const bucket = `server-${randomBytes(6).toString('hex')}`;
const passphrase = 'a recovery passphrase, kept elsewhere';
const input = { ...s3, bucket, secretAccessKey: 'minioadmin', passphrase };

const client = backupS3Client({ ...s3, secretAccessKey: 'minioadmin' });
const archives = new BackupRemote(client, { bucket, prefix: '_server/' });
const writeEnvVars = vi.fn(async () => {});
let projectsDir: string;
let service: ServerBackupService;

beforeAll(async () => {
  projectsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-projects-'));
  await fs.mkdir(path.join(projectsDir, 'acme'));
  await fs.writeFile(path.join(projectsDir, 'acme', '.env.prod'), 'CONFIG_ENCRYPTION_KEY=the-key\n');
  // Open and uncheckpointed, as the Console holds it: the rows are in the -wal file.
  const accounts = new Database(path.join(projectsDir, 'console-auth.db'));
  accounts.pragma('journal_mode = WAL');
  accounts.exec(`CREATE TABLE user (email text); INSERT INTO user VALUES ('owner@example.com')`);

  service = new ServerBackupService({
    projectsDir,
    consoleSecret: 'console-session-secret-at-least-32-characters',
    registry: { list: async () => [{ name: 'acme' }, { name: 'acme-pr-1', branch: { parent: 'acme' } }] },
    orchestrator: { writeEnvVars },
  });
});

afterAll(async () => {
  await archives.remove((await archives.list()).map(object => object.key));
  client.destroy();
  await fs.rm(projectsDir, { recursive: true, force: true });
});

describe('server backups', () => {
  it('refuses a destination it cannot write to, and keeps nothing', async () => {
    await expect(service.save({ ...input, secretAccessKey: 'wrong' })).rejects.toMatchObject({ status: 400 });
    expect((await service.view()).configured).toBe(false);
    expect(writeEnvVars).not.toHaveBeenCalled();
  });

  it('hands the destination to every project but the branches, and never shows the secrets', async () => {
    const { view, failed } = await service.save(input);
    expect(failed).toEqual([]);
    expect(view).toMatchObject({ configured: true, bucket });
    expect(JSON.stringify(view)).not.toContain(passphrase);
    expect(writeEnvVars.mock.calls).toEqual([['acme', expect.objectContaining({
      [BACKUP_ENV_KEYS.offsite]: 'true',
      [BACKUP_ENV_KEYS.prefix]: 'acme',
      [BACKUP_ENV_KEYS.secretAccessKey]: 'minioadmin',
    })]]);
    expect(await fs.readFile(path.join(projectsDir, 'backup-destination.json'), 'utf8')).not.toMatch(/recovery passphrase|"minioadmin".*secret/);
  });

  it('writes an archive that openssl and tar open without Motherbase', async () => {
    const { name } = await service.archive();
    const out = path.join(projectsDir, '..', `${path.basename(projectsDir)}-restored`);
    await fs.mkdir(out);
    try {
      const file = path.join(out, 'archive');
      await archives.download(name, file);
      expect((await fs.readFile(file)).includes('the-key')).toBe(false);
      execFileSync('sh', ['-c', `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in archive -pass env:PASS | tar xz`], {
        cwd: out, env: { ...process.env, PASS: passphrase },
      });
      expect(await fs.readFile(path.join(out, 'acme', '.env.prod'), 'utf8')).toBe('CONFIG_ENCRYPTION_KEY=the-key\n');
      const accounts = new Database(path.join(out, 'console-auth.db'), { readonly: true });
      expect(accounts.prepare('SELECT email FROM user').all()).toEqual([{ email: 'owner@example.com' }]);
      accounts.close();
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
    expect((await service.view()).lastArchiveAt).not.toBeNull();
    await service.archiveIfDue();
    expect(await archives.list()).toHaveLength(1);
  });

  it('refuses a value Compose would alter on its way to the project', () => {
    expect(() => parseDestination({ ...input, secretAccessKey: 'abc$HOME' })).toThrow('secretAccessKey');
    expect(() => parseDestination({ ...input, passphrase: 'short' })).toThrow('16 characters');
  });

  it('blanks the destination in every project when it is cleared', async () => {
    writeEnvVars.mockClear();
    await service.clear();
    expect(writeEnvVars).toHaveBeenCalledWith('acme', expect.objectContaining({ [BACKUP_ENV_KEYS.offsite]: '', [BACKUP_ENV_KEYS.secretAccessKey]: '' }));
  });
});
