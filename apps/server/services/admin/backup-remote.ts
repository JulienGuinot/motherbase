import fs from 'fs/promises';
import { randomUUID } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { Readable, Writable } from 'stream';
import { finished, pipeline } from 'stream/promises';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';
import { logActivity } from '../../lib/activity-log';
import { describeError } from '../../lib/errors';

export interface RemoteBackup {
  key: string;
  size: number;
  lastModified: string;
}

const DELETE_BATCH_SIZE = 1_000;
const DELETE_CONCURRENCY = 4;
const CHECK_TIMEOUT_MS = 15_000;
/** What the scheduled job names its dumps. Retention never deletes anything else. */
export const SCHEDULED_DUMP = /^motherbase-db-\d{4}-[\dT-]+Z\.sql$/;

function toReadable(body: unknown): Readable {
  if (body instanceof Readable) return body;
  if (body && typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
    return Readable.from(body as AsyncIterable<Uint8Array>);
  }
  throw new HttpException('S3 returned a non-streaming backup body', 502);
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

async function runBounded<T>(items: T[], concurrency: number, task: (item: T) => Promise<void>): Promise<void> {
  for (const group of chunks(items, concurrency)) {
    const results = await Promise.allSettled(group.map(task));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

export interface BackupDestination {
  /** Endpoint, bucket and region, without credentials. */
  label: string;
  /** False when copies land on the storage this project already uses, so losing the server loses both. */
  independent: boolean;
  /** Why this destination cannot be used, when it cannot. */
  error: string | null;
}

/**
 * Where offsite copies go. `aws` and `s3` name a destination explicitly; `auto`
 * keeps older installs working by falling back to the main S3_* storage. Its
 * credentials are only ever sent to its own endpoint.
 */
export function backupTarget(config = env) {
  const mode = config.BACKUP_S3_PROVIDER;
  const endpoint = mode === 'aws' ? '' : config.BACKUP_S3_ENDPOINT || (mode === 'auto' ? config.S3_ENDPOINT : '');
  const bucket = config.BACKUP_BUCKET;
  const region = config.BACKUP_S3_REGION || (mode === 'aws' ? '' : config.S3_REGION);
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..') ||
      /^\d+(?:\.\d+){3}$/.test(bucket) || [config.S3_BUCKET, config.S3_PUBLIC_BUCKET].includes(bucket)) {
    throw new HttpException('Use a dedicated private BACKUP_BUCKET distinct from storage buckets', 400);
  }
  if (!/^[a-z0-9-]+$/.test(region)) throw new HttpException('Set BACKUP_S3_REGION', 400);
  if (mode === 's3' && !endpoint) throw new HttpException('Set BACKUP_S3_ENDPOINT for S3-compatible storage', 400);
  if (endpoint) {
    const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || url.pathname !== '/') {
      throw new HttpException('BACKUP_S3_ENDPOINT must be an HTTP(S) origin without credentials', 400);
    }
  }
  const inherit = mode === 'auto' && endpoint === config.S3_ENDPOINT &&
    !config.BACKUP_S3_ACCESS_KEY_ID && !config.BACKUP_S3_SECRET_ACCESS_KEY;
  const accessKeyId = inherit ? config.S3_ACCESS_KEY_ID : config.BACKUP_S3_ACCESS_KEY_ID;
  const secretAccessKey = inherit ? config.S3_SECRET_ACCESS_KEY : config.BACKUP_S3_SECRET_ACCESS_KEY;
  if (!accessKeyId.trim() || !secretAccessKey.trim()) {
    throw new HttpException('Configure both backup S3 credentials for this destination', 400);
  }
  return {
    label: `${endpoint ? new URL(endpoint).origin : 'AWS S3'}/${bucket} (${region})`,
    independent: endpoint !== config.S3_ENDPOINT,
    client: {
      region,
      endpoint: endpoint || undefined,
      forcePathStyle: Boolean(endpoint), // MinIO and R2 need it, AWS does not
      credentials: { accessKeyId, secretAccessKey },
    },
  };
}

/** S3 wrapper scoped to the dedicated backup bucket. The client is injectable so tests can supply a fake. */
export class BackupRemote {
  constructor(private injected?: S3Client) {}

  private get client(): S3Client {
    return this.injected ??= new S3Client(backupTarget().client);
  }

  destination(): BackupDestination {
    try {
      const { label, independent } = backupTarget();
      return { label, independent, error: null };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      return { label: env.BACKUP_BUCKET, independent: false, error: error.message };
    }
  }

  /**
   * Prove the destination accepts what a backup cycle does: list, write, read
   * back and delete, on one object of its own holding nothing sensitive. Also
   * refuses a bucket that serves its objects to anyone. Never creates or
   * reconfigures a bucket.
   */
  async check(): Promise<void> {
    const { client } = backupTarget();
    const Bucket = this.bucket();
    const Key = `${this.prefix()}motherbase-check-${randomUUID()}`;
    const options = { abortSignal: AbortSignal.timeout(CHECK_TIMEOUT_MS) };

    await this.probe('list objects', () =>
      this.client.send(new ListObjectsV2Command({ Bucket, Prefix: this.prefix() || undefined, MaxKeys: 1 }), options)
    );
    await this.probe('write an object', () => this.client.send(new PutObjectCommand({ Bucket, Key, Body: Key }), options));
    try {
      await this.probe('read an object back', async () => {
        const { Body } = await this.client.send(new GetObjectCommand({ Bucket, Key }), options);
        if ((await Body?.transformToString()) !== Key) throw new Error('the object read back differs from the one written');
      });
      await this.probe('keep objects private', async () => {
        const origin = client.endpoint ?? `https://s3.${client.region}.amazonaws.com`;
        const response = await fetch(new URL(`/${Bucket}/${Key}`, origin), { signal: options.abortSignal, redirect: 'manual' });
        await response.body?.cancel();
        if (response.ok) throw new Error('the bucket is publicly readable');
      });
    } finally {
      await this.probe('delete an object', async () => {
        const { Errors } = await this.client.send(
          new DeleteObjectsCommand({ Bucket, Delete: { Objects: [{ Key }] } }),
          { abortSignal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }
        );
        if (Errors?.length) throw new Error(Errors[0].Message ?? Errors[0].Code ?? 'refused');
      });
    }
  }

  private async probe(step: string, task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      logActivity('error', 'job', `[backup] destination check could not ${step}: ${describeError(error)}`);
      throw new HttpException(
        `The backup bucket "${this.bucket()}" could not ${step}. Check that it exists, is private, and that its credentials allow it.`,
        400
      );
    }
  }

  bucket(): string {
    return env.BACKUP_BUCKET;
  }

  /**
   * `<BACKUP_PREFIX>/`, so projects can share one bucket. Without it, each
   * project's retention would count, and delete, the dumps of the others.
   */
  private prefix(): string {
    const prefix = env.BACKUP_PREFIX.replace(/^\/+|\/+$/g, '');
    return prefix ? `${prefix}/` : '';
  }

  async upload(localPath: string, key: string): Promise<void> {
    const stat = await fs.stat(localPath);
    const body = createReadStream(localPath);
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: this.bucket(), Key: this.prefix() + key, Body: body, ContentLength: stat.size })
      );
    } finally {
      body.destroy();
      await finished(body).catch(() => undefined);
    }
  }

  async list(): Promise<RemoteBackup[]> {
    const objects: Array<{ Key?: string; Size?: number; LastModified?: Date }> = [];
    let continuationToken: string | undefined;

    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket(),
          Prefix: this.prefix() || undefined,
          ContinuationToken: continuationToken,
        })
      );
      objects.push(...(res.Contents ?? []));
      continuationToken = res.NextContinuationToken;
    } while (continuationToken);

    return objects
      .filter(o => !!o.Key)
      .map(o => ({
        key: o.Key as string,
        size: Number(o.Size ?? 0),
        lastModified: (o.LastModified ?? new Date(0)).toISOString(),
      }))
      .sort((a, b) => b.lastModified.localeCompare(a.lastModified));
  }

  async download(key: string, destination: string | Writable): Promise<void> {
    // The bucket may hold other projects' dumps, under prefixes of their own.
    if (!key.startsWith(this.prefix())) throw new HttpException('Backup not found', 404);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket(), Key: key }));
    const body = toReadable(res.Body);
    if (typeof destination !== 'string') {
      await pipeline(body, destination);
      return;
    }

    const partialPath = `${destination}.${randomUUID()}.part`;
    try {
      await pipeline(body, createWriteStream(partialPath));
      await fs.rename(partialPath, destination);
    } catch (error) {
      await fs.unlink(partialPath).catch(() => undefined);
      throw error;
    }
  }

  /** Keep the newest `retention` scheduled dumps; delete the older ones, and nothing else in the bucket. */
  async prune(retention: number): Promise<string[]> {
    const keep = Math.max(0, Math.floor(retention));
    const all = await this.list();
    // By the time in the name: copying a bucket gives every object today's date.
    const stale = all
      .filter(o => o.key.startsWith(this.prefix()) && SCHEDULED_DUMP.test(o.key.slice(this.prefix().length)))
      .sort((a, b) => b.key.localeCompare(a.key))
      .slice(keep);
    const batches = chunks(stale, DELETE_BATCH_SIZE);
    await runBounded(batches, DELETE_CONCURRENCY, async batch => {
      const result = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket(),
          Delete: { Objects: batch.map(({ key }) => ({ Key: key })), Quiet: true },
        })
      );
      if (result.Errors?.length) {
        const failedKeys = result.Errors.map(error => error.Key).filter(Boolean).join(', ');
        throw new HttpException(`Failed to delete remote backups: ${failedKeys}`, 502);
      }
    });
    return stale.map(o => o.key);
  }
}
