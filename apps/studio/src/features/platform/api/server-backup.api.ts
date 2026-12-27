import { api } from '@/shared/lib/api';

/** Where every project copies its backups. The secrets are write-only. */
export interface BackupDestination {
  configured: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  updatedAt: string | null;
  lastArchiveAt: string | null;
  lastArchiveError: string | null;
}

export interface BackupDestinationInput {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  /** Blank keeps the stored one. */
  secretAccessKey: string;
  passphrase: string;
}

export const serverBackupApi = {
  get: () => api.get('/platform/backup-destination').then(r => r.data.data as BackupDestination),
  save: (body: BackupDestinationInput) =>
    api.put('/platform/backup-destination', body).then(r => r.data.data as BackupDestination & { failed: string[] }),
  clear: () => api.delete('/platform/backup-destination').then(r => r.data.data as { failed: string[] }),
  run: () => api.post('/platform/backup-destination/run').then(r => r.data.data as { name: string }),
};
