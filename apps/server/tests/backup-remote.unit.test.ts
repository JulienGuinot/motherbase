import { describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { Readable, Writable } from 'stream';
import { BackupRemote, backupTarget } from '../services/admin/backup-remote';

/** A key the scheduled job would write, distinct per `id`. */
const scheduled = (id: string | number) =>
  `motherbase-db-2026-01-01T00-00-00-${String(typeof id === 'string' ? id.charCodeAt(0) : id).padStart(6, '0')}Z.sql`;

/** Fake S3 client that records commands and answers by command class name. */
function fakeS3(objects: { Key: string; Size: number; LastModified: Date }[] = []) {
  const sent: any[] = [];
  const client = {
    send: vi.fn(async (cmd: any) => {
      sent.push(cmd);
      switch (cmd.constructor.name) {
        case 'ListObjectsV2Command':
          return { Contents: objects };
        default:
          return {};
      }
    }),
  };
  return { client: client as any, sent };
}

// ── BackupRemote (S3) ────────────────────────────────────────────────────────

describe('BackupRemote', () => {
  it('uploads to BACKUP_BUCKET and never the public bucket', async () => {
    const { client, sent } = fakeS3();
    const remote = new BackupRemote(client);
    const tmp = path.join(os.tmpdir(), `mb-backup-${Date.now()}.sql`);
    await fs.writeFile(tmp, 'dump-bytes');

    await remote.upload(tmp, 'motherbase-db.sql');

    expect(sent).toHaveLength(1);
    expect(sent[0].constructor.name).toBe('PutObjectCommand');
    expect(sent[0].input.Bucket).toBe('backups'); // BACKUP_BUCKET default
    expect(sent[0].input.Bucket).not.toBe('public');
    expect(sent[0].input.Key).toBe('motherbase-db.sql');
    expect(sent[0].input.ContentLength).toBe(Buffer.byteLength('dump-bytes'));
    expect(sent[0].input.Body).toBeInstanceOf(Readable);
    await fs.unlink(tmp).catch(() => {});
  });

  it('pruneRemote keeps exactly N newest and deletes the rest', async () => {
    const objects = [
      // The oldest dumps have the latest dates, as after copying a bucket.
      { Key: scheduled('a'), Size: 1, LastModified: new Date('2026-01-05') },
      { Key: scheduled('b'), Size: 1, LastModified: new Date('2026-01-04') },
      { Key: scheduled('c'), Size: 1, LastModified: new Date('2026-01-03') },
      { Key: scheduled('d'), Size: 1, LastModified: new Date('2026-01-02') },
      { Key: scheduled('e'), Size: 1, LastModified: new Date('2026-01-01') },
      // Not ours to delete, however old.
      { Key: 'motherbase-full-2020.tar', Size: 1, LastModified: new Date('2020-01-01') },
      { Key: 'someone-elses.sql', Size: 1, LastModified: new Date('2020-01-01') },
    ];
    const { client, sent } = fakeS3(objects);
    const remote = new BackupRemote(client);

    const deleted = await remote.prune(2);

    // Newest two by the time in their name: d and e.
    expect(deleted.sort()).toEqual(['a', 'b', 'c'].map(scheduled));
    const deleteCmds = sent.filter(c => c.constructor.name === 'DeleteObjectsCommand');
    expect(deleteCmds).toHaveLength(1);
    expect(deleteCmds[0].input.Bucket).toBe('backups');
    expect(deleteCmds[0].input.Delete.Objects.map(({ Key }: any) => Key).sort()).toEqual(['a', 'b', 'c'].map(scheduled));
  });

  it('keeps to its own folder of a bucket shared between projects', async () => {
    const { env } = await import('../config/env');
    env.BACKUP_PREFIX = 'shop.example.com';
    try {
      const ours = `shop.example.com/${scheduled(1)}`;
      const { client, sent } = fakeS3([
        { Key: ours, Size: 1, LastModified: new Date('2026-01-02') },
        { Key: `other.example.com/${scheduled(1)}`, Size: 1, LastModified: new Date('2026-01-01') },
      ]);
      expect(await new BackupRemote(client).prune(0)).toEqual([ours]);
      expect(sent[0].input.Prefix).toBe('shop.example.com/');
    } finally {
      env.BACKUP_PREFIX = '';
    }
  });

  it('paginates S3 listings with ContinuationToken beyond 1,000 objects', async () => {
    const firstPage = Array.from({ length: 1_000 }, (_, index) => ({
      Key: `backup-${index}`,
      Size: index,
      LastModified: new Date('2026-01-01'),
    }));
    const send = vi.fn(async (command: any) => {
      if (command.input.ContinuationToken === undefined) {
        return { Contents: firstPage, NextContinuationToken: 'page-2' };
      }
      return {
        Contents: [{ Key: 'backup-1000', Size: 1_000, LastModified: new Date('2026-01-02') }],
      };
    });
    const remote = new BackupRemote({ send } as any);

    const backups = await remote.list();

    expect(backups).toHaveLength(1_001);
    expect(backups[0].key).toBe('backup-1000');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].input.ContinuationToken).toBe('page-2');
  });

  it('streams downloads to files and writable consumers', async () => {
    const payload = [Buffer.from('large-'), Buffer.from('backup')];
    const send = vi.fn(async () => ({ Body: Readable.from(payload) }));
    const remote = new BackupRemote({ send } as any);
    const file = path.join(os.tmpdir(), `mb-download-${Date.now()}.sql`);

    await remote.download('backup.sql', file);
    expect(await fs.readFile(file, 'utf8')).toBe('large-backup');

    const received: Buffer[] = [];
    const consumer = new Writable({
      highWaterMark: 1,
      write(chunk, _encoding, done) {
        received.push(Buffer.from(chunk));
        setImmediate(done);
      },
    });
    await remote.download('backup.sql', consumer);
    expect(Buffer.concat(received).toString()).toBe('large-backup');
    await fs.unlink(file).catch(() => {});
  });

  it("refuses to download another project's dump from a shared bucket", async () => {
    const send = vi.fn();
    const remote = new BackupRemote({ send } as any);
    const { env } = await import('../config/env');
    const before = env.BACKUP_PREFIX;
    env.BACKUP_PREFIX = 'a.example.com';
    try {
      await expect(remote.download('b.example.com/motherbase-db.sql', '/dev/null')).rejects.toMatchObject({ statusCode: 404 });
      expect(send).not.toHaveBeenCalled();
    } finally {
      env.BACKUP_PREFIX = before;
    }
  });

  it('removes a partial file when the S3 download stream fails', async () => {
    const body = Readable.from(
      (async function* () {
        yield Buffer.from('partial');
        throw new Error('network interrupted');
      })()
    );
    const remote = new BackupRemote({ send: vi.fn(async () => ({ Body: body })) } as any);
    const file = path.join(os.tmpdir(), `mb-download-error-${Date.now()}.sql`);

    await expect(remote.download('backup.sql', file)).rejects.toThrow('network interrupted');
    await expect(fs.access(file)).rejects.toThrow();
  });

  it('deletes in S3 batches with at most four requests in flight', async () => {
    const objects = Array.from({ length: 5_001 }, (_, index) => ({
      Key: scheduled(index),
      Size: 1,
      LastModified: new Date(index),
    }));
    let active = 0;
    let maxActive = 0;
    const deleteSizes: number[] = [];
    const send = vi.fn(async (command: any) => {
      if (command.constructor.name === 'ListObjectsV2Command') return { Contents: objects };
      active += 1;
      maxActive = Math.max(maxActive, active);
      deleteSizes.push(command.input.Delete.Objects.length);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return {};
    });
    const remote = new BackupRemote({ send } as any);

    expect(await remote.prune(0)).toHaveLength(5_001);
    expect(deleteSizes).toEqual([1_000, 1_000, 1_000, 1_000, 1_000, 1]);
    expect(maxActive).toBe(4);
  });

  it('surfaces per-object S3 deletion errors', async () => {
    const send = vi.fn(async (command: any) =>
      command.constructor.name === 'ListObjectsV2Command'
        ? { Contents: [{ Key: scheduled(1), Size: 1, LastModified: new Date() }] }
        : { Errors: [{ Key: scheduled(1), Code: 'AccessDenied' }] }
    );
    const remote = new BackupRemote({ send } as any);

    await expect(remote.prune(0)).rejects.toMatchObject({ statusCode: 502 });
  });
});

describe('backupTarget', () => {
  const config = {
    BACKUP_S3_PROVIDER: 'auto', BACKUP_S3_ENDPOINT: '', BACKUP_S3_REGION: '', BACKUP_S3_ACCESS_KEY_ID: '',
    BACKUP_S3_SECRET_ACCESS_KEY: '', BACKUP_BUCKET: 'backups', S3_ENDPOINT: 'http://minio:9000', S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: 'main', S3_SECRET_ACCESS_KEY: 'main-secret', S3_BUCKET: 'uploads', S3_PUBLIC_BUCKET: 'public',
  };
  const target = (override: Partial<Record<keyof typeof config, string>>) => backupTarget({ ...config, ...override } as any);
  const own = { BACKUP_S3_ACCESS_KEY_ID: 'own', BACKUP_S3_SECRET_ACCESS_KEY: 'own-secret' };

  it('falls back to the main storage, and says that is not another server', () => {
    const { independent, client } = target({});
    expect(independent).toBe(false);
    expect(client).toMatchObject({ endpoint: 'http://minio:9000', credentials: { accessKeyId: 'main' } });
  });

  it('never sends the main credentials to another endpoint', () => {
    const elsewhere = { BACKUP_S3_ENDPOINT: 'https://s3.example.com' };
    expect(() => target(elsewhere)).toThrow(/credentials/);
    expect(() => target({ ...elsewhere, BACKUP_S3_ACCESS_KEY_ID: 'own' })).toThrow(/credentials/);
    expect(target({ ...elsewhere, ...own })).toMatchObject({ independent: true, client: { credentials: { accessKeyId: 'own' } } });
  });

  it('targets Amazon S3 without an endpoint, and requires its region', () => {
    expect(() => target({ BACKUP_S3_PROVIDER: 'aws', ...own })).toThrow(/REGION/);
    const { independent, client } = target({ BACKUP_S3_PROVIDER: 'aws', BACKUP_S3_REGION: 'eu-west-3', ...own });
    expect(independent).toBe(true);
    expect(client).toMatchObject({ region: 'eu-west-3', endpoint: undefined, forcePathStyle: false });
  });

  it('refuses a bucket the project already stores files in', () => {
    expect(() => target({ BACKUP_BUCKET: 'public' })).toThrow(/dedicated/);
    expect(() => target({ BACKUP_BUCKET: 'uploads' })).toThrow(/dedicated/);
  });
});

describe('BackupRemote.check', () => {
  /** An S3 double whose objects are, or are not, readable without credentials. */
  async function check(options: { anonymousStatus: number; deleteErrors?: unknown[] }) {
    const server = http.createServer((_req, res) => res.writeHead(options.anonymousStatus).end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { env } = await import('../config/env');
    const saved = { ...env };
    Object.assign(env, {
      BACKUP_S3_PROVIDER: 's3', BACKUP_S3_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      BACKUP_S3_REGION: 'us-east-1', BACKUP_S3_ACCESS_KEY_ID: 'k', BACKUP_S3_SECRET_ACCESS_KEY: 's',
    });
    const sent: string[] = [];
    let stored = '';
    const send = vi.fn(async (command: any) => {
      sent.push(command.constructor.name);
      if (command.constructor.name === 'PutObjectCommand') stored = command.input.Body;
      if (command.constructor.name === 'GetObjectCommand') return { Body: { transformToString: async () => stored } };
      if (command.constructor.name === 'DeleteObjectsCommand') return { Errors: options.deleteErrors };
      return {};
    });
    try {
      await new BackupRemote({ send } as any).check();
    } finally {
      Object.assign(env, saved);
      await new Promise(resolve => server.close(resolve));
    }
    return sent;
  }

  it('lists, writes, reads back and removes its probe', async () => {
    // Cloudflare R2 answers 400, not 403, to a request without credentials.
    expect(await check({ anonymousStatus: 400 })).toEqual([
      'ListObjectsV2Command', 'PutObjectCommand', 'GetObjectCommand', 'DeleteObjectsCommand',
    ]);
  });

  it('refuses a bucket anyone can read', async () => {
    await expect(check({ anonymousStatus: 200 })).rejects.toThrow(/could not keep objects private/);
  });

  it('refuses credentials that cannot delete, since retention would then never apply', async () => {
    await expect(check({ anonymousStatus: 403, deleteErrors: [{ Code: 'AccessDenied' }] })).rejects.toThrow(/could not delete/);
  });
});
