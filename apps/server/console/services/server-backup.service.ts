import { createCipheriv, pbkdf2Sync, randomBytes } from 'crypto';
import { createWriteStream, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGzip } from 'zlib';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { errorMessage } from '../../lib/errors';
import { BackupRemote, backupS3Client } from '../../services/admin/backup-remote';
import { tarStream, type TarStreamEntry } from '../../services/admin/tar-writer';
import { HttpError } from '../helpers/http-error';
import { createSecretBox, type SecretBox } from '../helpers/secret-box';

/**
 * Off-site backups for the whole server, set up once.
 *
 * Each project copies its own dumps and files: the Console only hands it the
 * destination, through `.env.prod`, like the organization's AI key. What no
 * project can copy is PROJECTS_DIR itself, with every project's encryption key
 * and the Console's own accounts. Without it, a restored database still holds
 * its encrypted settings and nothing can read them. The Console archives that,
 * encrypted, because the same bucket holds the data those keys protect.
 */

/** Not a possible project name, so it can never be a project's own folder. */
const SERVER_PREFIX = '_server';
const ARCHIVE_RETENTION = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 600_000;

/** Written into .env.prod, where Compose would expand, unquote or cut these characters. */
const envSafe = (label: string) => z.string().trim().min(1, `${label} is required`).max(500)
  .regex(/^[^\s$"'`#\\]+$/, `${label} contains characters that cannot be stored (spaces, quotes, $, # or \\)`);

const destinationSchema = z.object({
  /** Empty for AWS S3 itself. */
  endpoint: z.union([z.literal(''), envSafe('endpoint').refine(value => /^https?:\/\/[^/]+/.test(value), 'endpoint must be an http(s) URL')]).default(''),
  region: envSafe('region').default('us-east-1'),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'bucket must be a valid S3 bucket name'),
  accessKeyId: envSafe('accessKeyId'),
  /** Empty keeps the stored one: the form never receives it back. */
  secretAccessKey: z.union([z.literal(''), envSafe('secretAccessKey')]).default(''),
  /** Opens the server archive after the server is gone. Same rule: empty keeps it. */
  passphrase: z.union([z.literal(''), z.string().min(16, 'the recovery passphrase must be at least 16 characters').max(200)]).default(''),
});

interface StoredDestination {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  /** Sealed with the Console secret. */
  secretAccessKey: string;
  passphrase: string;
  updatedAt: string;
  lastArchiveAt?: string;
  lastArchiveError?: string | null;
}

export interface BackupDestinationView {
  configured: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  updatedAt: string | null;
  lastArchiveAt: string | null;
  lastArchiveError: string | null;
}

export const BACKUP_ENV_KEYS = {
  offsite: 'BACKUP_OFFSITE',
  endpoint: 'BACKUP_S3_ENDPOINT',
  region: 'BACKUP_S3_REGION',
  bucket: 'BACKUP_BUCKET',
  prefix: 'BACKUP_S3_PREFIX',
  accessKeyId: 'BACKUP_S3_ACCESS_KEY_ID',
  secretAccessKey: 'BACKUP_S3_SECRET_ACCESS_KEY',
} as const;

export function parseDestination(input: unknown) {
  const parsed = destinationSchema.safeParse(input ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map(issue => issue.message).join('; '));
  return parsed.data;
}

/**
 * The format `openssl enc -aes-256-cbc -pbkdf2` reads. The archive is needed on
 * the day this code is not running anywhere, so one command must open it:
 *
 *   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in <archive> | tar xz
 */
async function* encrypted(source: AsyncIterable<Buffer>, passphrase: string): AsyncGenerator<Buffer> {
  const salt = randomBytes(8);
  const derived = pbkdf2Sync(passphrase, salt, PBKDF2_ITERATIONS, 48, 'sha256');
  const cipher = createCipheriv('aes-256-cbc', derived.subarray(0, 32), derived.subarray(32));
  yield Buffer.concat([Buffer.from('Salted__'), salt]);
  for await (const chunk of source) yield cipher.update(chunk);
  yield cipher.final();
}

/** Every file of PROJECTS_DIR. SQLite files are copied through SQLite, never read mid-write. */
async function* serverEntries(root: string, scratch: string): AsyncGenerator<TarStreamEntry> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || /-(wal|shm|journal)$/.test(entry.name)) continue;
    const source = path.join(entry.parentPath, entry.name);
    let data: Buffer;
    if (/\.(db|sqlite3?)$/.test(entry.name)) {
      const copy = path.join(scratch, 'copy.db');
      const database = new Database(source, { readonly: true });
      try {
        await database.backup(copy);
      } finally {
        database.close();
      }
      data = await fs.readFile(copy);
      await fs.rm(copy, { force: true });
    } else {
      data = await fs.readFile(source);
    }
    yield { name: path.relative(root, source), size: data.length, body: [data] };
  }
}

interface ServerBackupDeps {
  projectsDir: string;
  consoleSecret: string;
  registry: { list(): Promise<Array<{ name: string; branch?: unknown }>> };
  orchestrator: { writeEnvVars(project: string, vars: Record<string, string>): Promise<void> };
  logs?: { push(entry: { level: 'info' | 'warn' | 'error'; source: string; message: string }): void };
  /** Overridable in tests. */
  remote?: (destination: Parameters<typeof backupS3Client>[0], bucket: string, prefix: string) => BackupRemote;
}

export class ServerBackupService {
  private readonly file: string;
  private readonly box: SecretBox;
  private timer?: ReturnType<typeof setInterval>;
  private archiving = false;

  constructor(private readonly deps: ServerBackupDeps) {
    this.file = path.join(deps.projectsDir, 'backup-destination.json');
    this.box = createSecretBox(deps.consoleSecret);
  }

  private async load(): Promise<StoredDestination | null> {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8')) as StoredDestination;
    } catch {
      return null;
    }
  }

  private async store(destination: StoredDestination): Promise<void> {
    await fs.writeFile(this.file, JSON.stringify(destination, null, 2), { mode: 0o600 });
  }

  async view(): Promise<BackupDestinationView> {
    const stored = await this.load();
    return {
      // Unreadable after CONSOLE_JWT_SECRET is rotated: it has to be entered again.
      configured: Boolean(stored && this.box.open(stored.secretAccessKey)),
      endpoint: stored?.endpoint ?? '',
      region: stored?.region ?? 'us-east-1',
      bucket: stored?.bucket ?? '',
      accessKeyId: stored?.accessKeyId ?? '',
      updatedAt: stored?.updatedAt ?? null,
      lastArchiveAt: stored?.lastArchiveAt ?? null,
      lastArchiveError: stored?.lastArchiveError ?? null,
    };
  }

  /** Check the destination by writing to it, keep it, and hand it to every project. */
  async save(input: unknown): Promise<{ view: BackupDestinationView; failed: string[] }> {
    const { secretAccessKey, passphrase, ...next } = parseDestination(input);
    const existing = await this.load();
    const secret = secretAccessKey || (existing && this.box.open(existing.secretAccessKey));
    const recovery = passphrase || (existing && this.box.open(existing.passphrase));
    if (!secret) throw new HttpError(400, 'secretAccessKey is required');
    if (!recovery) throw new HttpError(400, 'a recovery passphrase is required');

    await this.probe({ ...next, secretAccessKey: secret });
    await this.store({
      ...next,
      secretAccessKey: this.box.seal(secret),
      passphrase: this.box.seal(recovery),
      updatedAt: new Date().toISOString(),
      lastArchiveAt: existing?.lastArchiveAt,
      lastArchiveError: null,
    });
    return { view: await this.view(), failed: await this.push() };
  }

  /** Stop copying off-site. What is already in the bucket stays there. */
  async clear(): Promise<{ failed: string[] }> {
    await fs.rm(this.file, { force: true });
    return { failed: await this.push() };
  }

  /** The BACKUP_* vars one project should carry. A new one starts with them. */
  async envFor(project: string): Promise<Record<string, string>> {
    const stored = await this.load();
    const secret = stored && this.box.open(stored.secretAccessKey);
    if (!stored || !secret) return Object.fromEntries(Object.values(BACKUP_ENV_KEYS).map(key => [key, '']));
    return {
      [BACKUP_ENV_KEYS.offsite]: 'true',
      [BACKUP_ENV_KEYS.endpoint]: stored.endpoint,
      [BACKUP_ENV_KEYS.region]: stored.region,
      [BACKUP_ENV_KEYS.bucket]: stored.bucket,
      [BACKUP_ENV_KEYS.prefix]: project,
      [BACKUP_ENV_KEYS.accessKeyId]: stored.accessKeyId,
      [BACKUP_ENV_KEYS.secretAccessKey]: secret,
    };
  }

  private async push(): Promise<string[]> {
    const failed: string[] = [];
    for (const project of await this.deps.registry.list()) {
      // A preview branch is a copy that lives a few days.
      if (project.branch) continue;
      try {
        await this.deps.orchestrator.writeEnvVars(project.name, await this.envFor(project.name));
      } catch {
        failed.push(project.name);
      }
    }
    return failed;
  }

  private remoteFor(destination: Pick<StoredDestination, 'endpoint' | 'region' | 'bucket' | 'accessKeyId' | 'secretAccessKey'>): BackupRemote {
    const prefix = `${SERVER_PREFIX}/`;
    if (this.deps.remote) return this.deps.remote(destination, destination.bucket, prefix);
    return new BackupRemote(backupS3Client(destination), { bucket: destination.bucket, prefix });
  }

  private async probe(destination: Parameters<ServerBackupService['remoteFor']>[0]): Promise<void> {
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'mb-probe-')), 'write-test');
    try {
      await fs.writeFile(file, 'motherbase');
      const remote = this.remoteFor(destination);
      await remote.upload(file, 'write-test');
      await remote.remove(['write-test']);
    } catch (error) {
      throw new HttpError(400, `The destination refused a test write: ${errorMessage(error)}`);
    } finally {
      await fs.rm(path.dirname(file), { recursive: true, force: true });
    }
  }

  start(intervalMs = 60 * 60 * 1000) {
    this.timer = setInterval(() => void this.archiveIfDue().catch(() => undefined), intervalMs);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async archiveIfDue(): Promise<void> {
    const stored = await this.load();
    if (!stored) return;
    if (stored.lastArchiveAt && Date.now() - Date.parse(stored.lastArchiveAt) < DAY_MS) return;
    await this.archive();
  }

  /** Archive PROJECTS_DIR, encrypt it, and copy it off-site. */
  async archive(): Promise<{ name: string }> {
    if (this.archiving) throw new HttpError(409, 'a server archive is already running');
    const stored = await this.load();
    const secretAccessKey = stored && this.box.open(stored.secretAccessKey);
    const passphrase = stored && this.box.open(stored.passphrase);
    if (!stored || !secretAccessKey || !passphrase) throw new HttpError(409, 'no backup destination is configured');

    this.archiving = true;
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-server-'));
    try {
      const name = `motherbase-server-${new Date().toISOString().replace(/[:.]/g, '-')}.tar.gz.enc`;
      const file = path.join(scratch, name);
      await pipeline(
        Readable.from(tarStream(serverEntries(this.deps.projectsDir, scratch))),
        createGzip(),
        source => encrypted(source as AsyncIterable<Buffer>, passphrase),
        createWriteStream(file),
      );
      const remote = this.remoteFor({ ...stored, secretAccessKey });
      await remote.upload(file, name);
      await remote.prune(ARCHIVE_RETENTION);
      await this.recordArchive({ lastArchiveAt: new Date().toISOString(), lastArchiveError: null });
      this.deps.logs?.push({ level: 'info', source: 'console', message: `server archive ${name} copied off-site` });
      return { name };
    } catch (error) {
      const message = errorMessage(error);
      await this.recordArchive({ lastArchiveError: message });
      this.deps.logs?.push({ level: 'error', source: 'console', message: `server archive failed: ${message}` });
      throw error;
    } finally {
      this.archiving = false;
      await fs.rm(scratch, { recursive: true, force: true });
    }
  }

  /** Onto what is stored now: the destination may have been edited meanwhile. */
  private async recordArchive(patch: Pick<StoredDestination, 'lastArchiveAt' | 'lastArchiveError'>): Promise<void> {
    const current = await this.load();
    if (current) await this.store({ ...current, ...patch });
  }
}
