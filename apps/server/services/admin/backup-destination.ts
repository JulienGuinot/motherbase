import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';
import { BackupRemote, backupS3Client, type BackupDestination } from './backup-remote';

/** Hosts that only resolve on this machine: a copy sent there dies with it. */
function isOnThisServer(endpoint: string): boolean {
  if (!endpoint) return false; // AWS S3
  try {
    const { hostname } = new URL(endpoint);
    return !hostname.includes('.') || /^(127\.|\[?::1)/.test(hostname);
  } catch {
    return false;
  }
}

/**
 * Where backups are copied to, or why they are not.
 *
 * BACKUP_S3_* names the destination. Without it the project's own S3 is used,
 * but only when that is somewhere else: a Console project stores its files in a
 * MinIO beside it, and a "copy" there is lost with the server.
 */
export function backupDestination(): { destination: BackupDestination } | { reason: string } {
  const dedicated = Boolean(env.BACKUP_S3_ACCESS_KEY_ID && env.BACKUP_S3_SECRET_ACCESS_KEY);
  if (!dedicated && (env.STORAGE_DRIVER !== 's3' || isOnThisServer(env.S3_ENDPOINT))) {
    return { reason: 'No S3 destination outside this server is configured. Set one in the Console (Server > Backups), or through BACKUP_S3_*.' };
  }
  if (env.BACKUP_BUCKET === env.S3_PUBLIC_BUCKET) return { reason: 'BACKUP_BUCKET must not be the public bucket' };
  const prefix = env.BACKUP_S3_PREFIX.replace(/^\/+|\/+$/g, '');
  return {
    destination: {
      endpoint: env.BACKUP_S3_ENDPOINT || (dedicated ? '' : env.S3_ENDPOINT),
      region: env.BACKUP_S3_REGION || env.S3_REGION,
      accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID || env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY || env.S3_SECRET_ACCESS_KEY,
      bucket: env.BACKUP_BUCKET,
      prefix: prefix ? `${prefix}/` : '',
    },
  };
}

/** The configured destination, or a 409 that says what is missing. */
export function configuredRemote(): BackupRemote {
  const resolved = backupDestination();
  if ('reason' in resolved) throw new HttpException(resolved.reason, 409);
  return new BackupRemote(backupS3Client(resolved.destination), resolved.destination);
}
