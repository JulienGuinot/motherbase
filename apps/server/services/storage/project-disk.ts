import fs from 'fs/promises';
import path from 'path';
import type { PrismaClient } from '@prisma/client';
import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';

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

  constructor(
    private readonly measure: () => Promise<number>,
    private readonly limitBytes = env.PROJECT_DISK_GB * GIB
  ) {}

  /** Throws a 413 when `bytes` more would not fit. Counts them until the next measurement. */
  async assertRoom(bytes: number): Promise<void> {
    if (!this.limitBytes || bytes <= 0) return;
    await this.refresh(FRESH_MS);
    if (this.used + bytes > this.limitBytes) await this.refresh(RECHECK_MS);
    if (this.used + bytes > this.limitBytes) {
      throw new HttpException(
        `Project disk quota exceeded (${(this.used / GIB).toFixed(1)} of ${this.limitBytes / GIB} GB used by the database, files and backups)`,
        413
      );
    }
    this.used += bytes;
  }

  private async refresh(maxAgeMs: number): Promise<void> {
    if (Date.now() - this.measuredAt < maxAgeMs) return;
    this.used = await this.measure();
    this.measuredAt = Date.now();
  }
}

export async function projectDiskUsage(prisma: PrismaClient): Promise<number> {
  const [[{ bytes }], backups] = await Promise.all([
    prisma.$queryRaw<Array<{ bytes: bigint }>>`
      SELECT (pg_database_size(current_database()) + coalesce((SELECT sum(size) FROM storage.files), 0))::bigint AS bytes`,
    directorySize(path.resolve(process.cwd(), env.BACKUP_DIR)),
  ]);
  return Number(bytes) + backups;
}

async function directorySize(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(
    entries
      .filter(entry => entry.isFile())
      // A backup may be pruned while it is being counted.
      .map(entry => fs.stat(path.join(entry.parentPath, entry.name)).then(({ size }) => size, () => 0))
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}
