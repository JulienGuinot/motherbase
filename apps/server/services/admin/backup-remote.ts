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
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { HttpException } from '../../exceptions/http-exception';

export interface RemoteBackup {
  key: string;
  size: number;
  lastModified: string;
}

const DELETE_BATCH_SIZE = 1_000;
const DELETE_CONCURRENCY = 4;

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

export async function runBounded<T>(items: T[], concurrency: number, task: (item: T) => Promise<void>): Promise<void> {
  for (const group of chunks(items, concurrency)) {
    const results = await Promise.allSettled(group.map(task));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

export interface BackupDestination {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Ends with `/` when set. Keeps projects that share one bucket apart. */
  prefix: string;
}

/** `forcePathStyle` keeps MinIO and R2 compatible. */
export function backupS3Client(destination: Omit<BackupDestination, 'bucket' | 'prefix'>): S3Client {
  const { endpoint, region, accessKeyId, secretAccessKey } = destination;
  return new S3Client({
    region,
    endpoint: endpoint || undefined,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    // Several S3-compatible providers refuse the checksum trailers the SDK adds by default.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

/**
 * Thin S3 wrapper scoped to one project's prefix of the backup bucket. Callers
 * see keys without the prefix, so no operation here can reach another project's
 * backups. The S3 client is injectable so tests can supply a fake.
 */
export class BackupRemote {
  constructor(
    private readonly client: S3Client,
    private readonly target: Pick<BackupDestination, 'bucket' | 'prefix'>,
  ) {}

  private object(key: string) {
    return { Bucket: this.target.bucket, Key: this.target.prefix + key };
  }

  /** A first backup must not fail because nobody created the bucket by hand. */
  private async withBucket<T>(send: () => Promise<T>): Promise<T> {
    try {
      return await send();
    } catch (error) {
      if ((error as { name?: string }).name !== 'NoSuchBucket') throw error;
      await this.client.send(new CreateBucketCommand({ Bucket: this.target.bucket }));
      return send();
    }
  }

  async upload(localPath: string, key: string): Promise<void> {
    const stat = await fs.stat(localPath);
    await this.withBucket(async () => {
      const body = createReadStream(localPath);
      try {
        await this.put(key, body, stat.size);
      } finally {
        body.destroy();
        await finished(body).catch(() => undefined);
      }
    });
  }

  async put(key: string, body: Readable | string, size: number): Promise<void> {
    await this.client.send(new PutObjectCommand({ ...this.object(key), Body: body, ContentLength: size }));
  }

  async open(key: string): Promise<Readable> {
    return toReadable((await this.client.send(new GetObjectCommand(this.object(key)))).Body);
  }

  /** Objects directly under `folder` (the backups themselves by default), newest first. */
  async list(folder = '', { recursive = false } = {}): Promise<RemoteBackup[]> {
    const objects: Array<{ Key?: string; Size?: number; LastModified?: Date }> = [];
    let continuationToken: string | undefined;

    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.target.bucket,
          Prefix: this.target.prefix + folder,
          Delimiter: recursive ? undefined : '/',
          ContinuationToken: continuationToken,
        })
      ).catch((error: { name?: string }) => {
        if (error.name === 'NoSuchBucket') return { Contents: [], NextContinuationToken: undefined };
        throw error;
      });
      objects.push(...(res.Contents ?? []));
      continuationToken = res.NextContinuationToken;
    } while (continuationToken);

    return objects
      .filter(o => !!o.Key)
      .map(o => ({
        key: (o.Key as string).slice(this.target.prefix.length),
        size: Number(o.Size ?? 0),
        lastModified: (o.LastModified ?? new Date(0)).toISOString(),
      }))
      .sort((a, b) => b.lastModified.localeCompare(a.lastModified));
  }

  async download(key: string, destination: string | Writable): Promise<void> {
    const body = await this.open(key);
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

  /** Keep the newest `retention` backups; delete the rest. */
  async prune(retention: number): Promise<string[]> {
    const keep = Math.max(0, Math.floor(retention));
    const stale = (await this.list()).slice(keep).map(object => object.key);
    await this.remove(stale);
    return stale;
  }

  async remove(keys: string[]): Promise<void> {
    await runBounded(chunks(keys, DELETE_BATCH_SIZE), DELETE_CONCURRENCY, async batch => {
      const result = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.target.bucket,
          Delete: { Objects: batch.map(key => ({ Key: this.target.prefix + key })), Quiet: true },
        })
      );
      if (result.Errors?.length) {
        const failedKeys = result.Errors.map(error => error.Key).filter(Boolean).join(', ');
        throw new HttpException(`Failed to delete remote backups: ${failedKeys}`, 502);
      }
    });
  }
}
