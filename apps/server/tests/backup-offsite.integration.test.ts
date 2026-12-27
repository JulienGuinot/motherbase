import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { copyFiles, fileVersions, pruneFiles, restoreFiles } from '../services/admin/backup-files';
import { BackupRemote, backupS3Client } from '../services/admin/backup-remote';

// The off-site copy against a real S3 server: signatures, a bucket nobody
// created, prefixes and streamed bodies are what a fake client cannot check.
const client = backupS3Client({
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:59000',
  region: 'us-east-1',
  accessKeyId: 'minioadmin',
  secretAccessKey: 'minioadmin',
});
const bucket = `backups-${randomBytes(6).toString('hex')}`;
const projects = { acme: new BackupRemote(client, { bucket, prefix: 'acme/' }), globex: new BackupRemote(client, { bucket, prefix: 'globex/' }) };

interface Row { id: string; bucket: string; key: string; mime: string; size: number; visibility: 'private'; etag: string; updatedAt: Date }
let rows: Row[] = [];
const bytes = new Map<string, Buffer>();

function store(key: string, content: string): void {
  bytes.set(`uploads/${key}`, Buffer.from(content));
  rows = rows.filter(row => row.key !== key);
  rows.push({ id: `id-${key}`, bucket: 'uploads', key, mime: 'text/plain', size: content.length, visibility: 'private', etag: `${key}-${content}`, updatedAt: new Date() });
}

const prisma = { file: { findMany: async () => rows } } as never;
const storage = {
  adminStreamFile: async (id: string) => {
    const row = rows.find(candidate => candidate.id === id) as Row;
    const body = bytes.get(`${row.bucket}/${row.key}`);
    if (!body) throw new Error('Object not found');
    return { body: Readable.from([body]), contentLength: body.length, mime: row.mime, version: '' };
  },
  hasObject: async (b: string, key: string) => bytes.has(`${b}/${key}`),
  putRestoredObject: async (input: { bucket: string; key: string; body: Readable }) => {
    const chunks: Buffer[] = [];
    for await (const chunk of input.body) chunks.push(Buffer.from(chunk));
    bytes.set(`${input.bucket}/${input.key}`, Buffer.concat(chunks));
  },
};
const deps = { prisma, storage, remote: projects.acme };
let dump: string;

beforeAll(async () => {
  dump = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'mb-offsite-')), 'dump.sql');
  await fs.writeFile(dump, 'CREATE TABLE x ();');
});
beforeEach(() => {
  rows = [];
  bytes.clear();
});
afterAll(async () => {
  await fs.rm(path.dirname(dump), { recursive: true, force: true });
  for (const remote of Object.values(projects)) {
    await remote.remove((await remote.list('', { recursive: true })).map(object => object.key));
  }
  client.destroy();
});

describe('off-site backups', () => {
  it('creates the bucket, and keeps the projects sharing it apart', async () => {
    expect(await projects.acme.list()).toEqual([]);
    await projects.acme.upload(dump, 'one.sql');
    await projects.globex.upload(dump, 'other.sql');

    expect((await projects.acme.list()).map(backup => backup.key)).toEqual(['one.sql']);
    expect(await projects.acme.prune(0)).toEqual(['one.sql']);
    expect((await projects.globex.list()).map(backup => backup.key)).toEqual(['other.sql']);
  });

  it('uploads each version of a file once, and restores the version a backup was taken with', async () => {
    store('kept.txt', 'kept');
    store('edited.txt', 'v1');
    store('deleted.txt', 'gone');
    await projects.acme.upload(dump, 'monday.sql');
    expect(await copyFiles(deps, 'monday.sql')).toEqual({ total: 3, uploaded: 3 });

    store('edited.txt', 'v2');
    rows = rows.filter(row => row.key !== 'deleted.txt');
    bytes.delete('uploads/deleted.txt');
    await projects.acme.upload(dump, 'tuesday.sql');
    expect(await copyFiles(deps, 'tuesday.sql')).toEqual({ total: 2, uploaded: 1 });

    expect(await restoreFiles(deps, 'monday.sql', await fileVersions(prisma))).toBe(2);
    expect(bytes.get('uploads/edited.txt')?.toString()).toBe('v1');
    expect(bytes.get('uploads/deleted.txt')?.toString()).toBe('gone');

    // Only the newest dump stays: the files it does not name go, the others do not.
    expect(await projects.acme.prune(1)).toEqual(['monday.sql']);
    expect(await pruneFiles(projects.acme)).toBe(2);
    expect(await projects.acme.list('files/', { recursive: true })).toHaveLength(2);
    expect((await projects.acme.list('manifests/')).map(object => object.key)).toEqual(['manifests/tuesday.sql.json']);
  });

  it('saves the other files when one has lost its bytes', async () => {
    store('fine.txt', 'fine');
    store('lost.txt', 'lost');
    bytes.delete('uploads/lost.txt');
    expect(await copyFiles(deps, 'partial.sql')).toEqual({ total: 1, uploaded: 1 });
  });
});
