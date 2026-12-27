import { FileStatus, type File, type PrismaClient } from '@prisma/client';
import { errorMessage } from '../../lib/errors';
import { logActivity } from '../../lib/activity-log';
import type { StorageService } from '../storage/storage.service';
import { runBounded, type BackupRemote } from './backup-remote';

/**
 * The project's stored files, copied beside its database dumps.
 *
 * Each version of a file is one object that is uploaded once, and each dump has
 * a manifest naming the versions it goes with. So a nightly backup transfers
 * only what changed, and restoring last Tuesday brings back last Tuesday's
 * files, including one overwritten or deleted since.
 */
const FILES = 'files/';
const MANIFESTS = 'manifests/';
const CONCURRENCY = 4;

type StoredFile = Pick<File, 'id' | 'bucket' | 'key' | 'mime' | 'size' | 'visibility' | 'etag' | 'updatedAt'>;

export interface ManifestEntry {
  bucket: string;
  key: string;
  mime: string | null;
  size: number;
  visibility: File['visibility'];
  /** Name of the copy under files/. */
  object: string;
}

interface Manifest {
  dump: string;
  createdAt: string;
  files: ManifestEntry[];
}

export interface FilesDeps {
  prisma: PrismaClient;
  storage: Pick<StorageService, 'adminStreamFile' | 'putRestoredObject' | 'hasObject'>;
  remote: BackupRemote;
}

/** Changes whenever the bytes do. The etag is their MD5; files uploaded straight to S3 have none. */
export function objectName(file: Pick<StoredFile, 'id' | 'etag' | 'size' | 'updatedAt'>): string {
  return `${file.id}/${file.etag ?? file.updatedAt.getTime()}-${file.size}`;
}

const manifestKey = (dump: string) => `${MANIFESTS}${dump}.json`;

async function currentFiles(prisma: PrismaClient): Promise<StoredFile[]> {
  return prisma.file.findMany({
    where: { status: FileStatus.ready },
    select: { id: true, bucket: true, key: true, mime: true, size: true, visibility: true, etag: true, updatedAt: true },
  });
}

/** Upload the file versions the destination lacks, then the manifest that goes with `dump`. */
export async function copyFiles({ prisma, storage, remote }: FilesDeps, dump: string): Promise<{ total: number; uploaded: number }> {
  const files = await currentFiles(prisma);
  const known = new Set((await remote.list(FILES, { recursive: true })).map(object => object.key.slice(FILES.length)));
  const entries: ManifestEntry[] = [];
  let uploaded = 0;

  await runBounded(files, CONCURRENCY, async file => {
    const object = objectName(file);
    if (!known.has(object)) {
      const source = await storage.adminStreamFile(file.id).catch(error => {
        // Deleted since the listing, or a row whose bytes were already lost.
        // Neither may stop every other file from being saved.
        logActivity('warn', 'job', `[backup] ${file.bucket}/${file.key} could not be read: ${errorMessage(error)}`);
        return null;
      });
      if (!source) return;
      await remote.put(`${FILES}${object}`, source.body, source.contentLength >= 0 ? source.contentLength : file.size);
      uploaded += 1;
    }
    const { bucket, key, mime, size, visibility } = file;
    entries.push({ bucket, key, mime, size, visibility, object });
  });

  const manifest = JSON.stringify({ dump, createdAt: new Date().toISOString(), files: entries } satisfies Manifest);
  await remote.put(manifestKey(dump), manifest, Buffer.byteLength(manifest));
  return { total: entries.length, uploaded };
}

async function readManifest(remote: BackupRemote, key: string): Promise<Manifest> {
  const chunks: Buffer[] = [];
  for await (const chunk of await remote.open(key)) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Manifest;
}

/**
 * Forget the manifests of pruned dumps, then the file versions no remaining
 * manifest names. Every manifest is read before anything is deleted: one that
 * cannot be read stops the pruning, not the retention of its files.
 */
export async function pruneFiles(remote: BackupRemote): Promise<number> {
  const dumps = new Set((await remote.list()).map(backup => manifestKey(backup.key)));
  const manifests = (await remote.list(MANIFESTS)).map(object => object.key);
  const kept = new Set<string>();
  for (const key of manifests.filter(manifest => dumps.has(manifest))) {
    for (const file of (await readManifest(remote, key)).files) kept.add(`${FILES}${file.object}`);
  }
  const orphans = (await remote.list(FILES, { recursive: true })).map(object => object.key).filter(key => !kept.has(key));
  await remote.remove([...manifests.filter(manifest => !dumps.has(manifest)), ...orphans]);
  return orphans.length;
}

/** The version of every file held right now, to tell afterwards which ones a restore must bring back. */
export async function fileVersions(prisma: PrismaClient): Promise<Map<string, string>> {
  return new Map((await currentFiles(prisma)).map(file => [`${file.bucket}/${file.key}`, objectName(file)]));
}

/** Put back the files `dump` was taken with, except those already in place. */
export async function restoreFiles({ storage, remote }: Omit<FilesDeps, 'prisma'>, dump: string, before: Map<string, string>): Promise<number> {
  const exists = (await remote.list(MANIFESTS)).some(object => object.key === manifestKey(dump));
  if (!exists) return 0;
  const { files } = await readManifest(remote, manifestKey(dump));
  let restored = 0;
  await runBounded(files, CONCURRENCY, async file => {
    const unchanged = before.get(`${file.bucket}/${file.key}`) === file.object;
    if (unchanged && (await storage.hasObject(file.bucket, file.key))) return;
    await storage.putRestoredObject({
      bucket: file.bucket,
      key: file.key,
      body: await remote.open(`${FILES}${file.object}`),
      contentLength: file.size,
      contentType: file.mime ?? undefined,
      visibility: file.visibility,
    });
    restored += 1;
  });
  return restored;
}
