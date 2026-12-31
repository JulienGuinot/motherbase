import fs from 'fs/promises';
import path from 'path';
import type { PrismaClient } from '@prisma/client';
import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';
import { logActivity } from '../../lib/activity-log';
import { describeError } from '../../lib/errors';

const GIB = 1024 ** 3;
/** How long a measurement stands in for the next ones: a burst of uploads must not each walk the disk. */
const FRESH_MS = 30_000;
/** Measured again before refusing, unless it was this recent: someone may just have made room. */
const RECHECK_MS = 2_000;

/**
 * The project's disk quota, over its database, files and local backups together.
 *
 * MinIO caps each of the two buckets at the whole quota, which lets the project
 * reach several times it. This is what makes the figure in Studio the limit.
 */
export class ProjectDisk {
  private used = 0;
  private measuredAt = 0;
  private measuring: Promise<void> | null = null;
  /** Counted since the running measurement began, which it may have missed. */
  private addedMeanwhile = 0;
  /** Bytes of unfinished resumable uploads, which no table knows about. */
  private readonly held = new Map<string, { bytes: number; until: number }>();

  constructor(
    private readonly measure: () => Promise<number>,
    private readonly limitBytes = env.PROJECT_DISK_GB * GIB
  ) {}

  /** Throws a 413 when `bytes` more would not fit. */
  async check(bytes: number): Promise<void> {
    await this.fit(bytes, false);
  }

  /** The same, and counts them until the next measurement finds them. */
  async assertRoom(bytes: number): Promise<void> {
    await this.fit(bytes, true);
  }

  /** `id` now takes `bytes`, until it is released or its upload expires. */
  hold(id: string, bytes: number, ttlMs: number): void {
    this.held.set(id, { bytes, until: Date.now() + ttlMs });
  }

  release(id: string): void {
    this.held.delete(id);
  }

  private async fit(bytes: number, count: boolean): Promise<void> {
    if (!this.limitBytes || bytes <= 0) return;
    await this.refresh(FRESH_MS);
    if (this.total() + bytes > this.limitBytes) await this.refresh(RECHECK_MS);
    // Nothing is awaited from here on: two uploads cannot take the same room.
    if (this.total() + bytes > this.limitBytes) {
      throw new HttpException(
        `Project disk quota exceeded (${(this.total() / GIB).toFixed(1)} of ${this.limitBytes / GIB} GB used by the database, files and backups)`,
        413
      );
    }
    if (!count) return;
    this.used += bytes;
    this.addedMeanwhile += bytes;
  }

  private total(): number {
    let bytes = this.used;
    for (const [id, upload] of this.held) {
      if (upload.until < Date.now()) this.held.delete(id);
      else bytes += upload.bytes;
    }
    return bytes;
  }

  private async refresh(maxAgeMs: number): Promise<void> {
    if (Date.now() - this.measuredAt < maxAgeMs) return;
    this.measuring ??= this.remeasure().finally(() => {
      this.measuring = null;
    });
    await this.measuring;
  }

  private async remeasure(): Promise<void> {
    this.addedMeanwhile = 0;
    const measured = await this.measure();
    this.used = measured + this.addedMeanwhile;
    this.measuredAt = Date.now();
  }
}

export async function projectDiskUsage(prisma: PrismaClient): Promise<number> {
  const [[{ bytes }], backups] = await Promise.all([
    prisma.$queryRaw<Array<{ bytes: bigint }>>`
      SELECT (pg_database_size(current_database()) + coalesce((SELECT sum(size) FROM storage.files), 0)
        + coalesce((SELECT sum(size) FROM storage.s3_multipart_parts), 0))::bigint AS bytes`,
    directorySize(path.resolve(process.cwd(), env.BACKUP_DIR)),
  ]);
  return Number(bytes) + backups;
}

async function directorySize(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    // No backup was ever made. Anything else hides them from the quota.
    if (error.code !== 'ENOENT') logActivity('warn', 'storage', `[storage] backups not counted: ${describeError(error)}`);
    return [];
  });
  const sizes = await Promise.all(
    entries
      .filter(entry => entry.isFile())
      // A backup may be pruned while it is being counted.
      .map(entry => fs.stat(path.join(entry.parentPath, entry.name)).then(({ size }) => size, () => 0))
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}
