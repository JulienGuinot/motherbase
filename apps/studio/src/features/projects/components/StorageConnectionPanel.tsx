'use client';

import { useQuery } from '@tanstack/react-query';
import { Skeleton } from '@/shared/ui/Skeleton';
import { EmptyState } from '@/shared/ui/EmptyState';
import { Caution, CredentialList } from '@/features/projects/components/CredentialList';
import { storageConnectionApi } from '@/features/projects/api/storage-connection.api';

/**
 * How to reach this project's object storage with a plain S3 client, not the
 * SDK, and not a console login. MinIO has never heard of a console operator's
 * email and password; it only knows the S3 access key pair below.
 */
export function StorageConnectionPanel() {
  const query = useQuery({ queryKey: ['storage-connection'], queryFn: storageConnectionApi.get });
  const info = query.data;

  if (query.isLoading) {
    return (
      <div className="space-y-2">
        <Skeleton style={{ height: 16, width: '70%' }} />
        <Skeleton style={{ height: 16, width: '50%' }} />
      </div>
    );
  }
  if (!info) return null;

  if (info.driver === 'local') {
    return (
      <EmptyState
        size="md"
        mascot="plug-cable"
        title="No S3-compatible endpoint"
        description="This project stores files on local disk (STORAGE_DRIVER=local), so there is no MinIO/S3 endpoint to connect to directly."
      />
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-dim)', maxWidth: '72ch' }}>
        Point an S3 client (aws-cli, boto3, Cyberduck, rclone) straight at this project's object storage.
      </p>

      <Caution>
        These are the S3 root credentials (<span className="mono">S3_ACCESS_KEY_ID</span> /{' '}
        <span className="mono">S3_SECRET_ACCESS_KEY</span>), not your console login: an S3 client given your console
        email and password is refused.
      </Caution>

      <CredentialList
        title="Credentials"
        items={[
          { label: 'Endpoint', value: info.endpoint || '(default AWS S3 endpoint)' },
          { label: 'Region', value: info.region },
          { label: 'Access key', value: info.accessKeyId, secret: true },
          { label: 'Secret key', value: info.secretAccessKey, secret: true },
          { label: 'Bucket', value: info.bucket },
          { label: 'Public bucket', value: info.publicBucket },
        ]}
      />

      <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-mute)', maxWidth: '80ch' }}>
        The endpoint is the address the API container uses; on a local Docker deployment only the project's network
        reaches it. From your own machine, use the MinIO port published on the host instead (by default{' '}
        <span className="mono">localhost:59000</span>) with the same keys.
      </p>
    </div>
  );
}
