'use client';

import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CodeBlock } from '@/shared/ui/CodeBlock';
import { Segmented, type SegmentedOption } from '@/shared/ui/Segmented';
import { Skeleton } from '@/shared/ui/Skeleton';
import { Caution, CredentialList } from '@/features/projects/components/CredentialList';
import { dbConnectionApi, type DbConnectionInfo } from '@/features/projects/api/db-connection.api';

type Mode = 'tunnel' | 'direct' | 'internal';

const MODE_OPTIONS: SegmentedOption<Mode>[] = [
  { value: 'tunnel', label: 'SSH tunnel' },
  { value: 'direct', label: 'Public port' },
  { value: 'internal', label: 'Another container' },
];

/**
 * The connection string, and how to actually reach it.
 *
 * Three modes rather than one string, because the honest answer depends on where
 * the caller runs. Showing only the internal URI (what the API container uses)
 * would be the shortest panel and would not connect anyone's ORM, which is the
 * whole reason this exists.
 */
function uriFor(info: DbConnectionInfo, mode: Mode, host: string): string {
  const auth = `${encodeURIComponent(info.user)}:${encodeURIComponent(info.password)}`;
  if (mode === 'internal') return info.internalUri;
  const port = mode === 'tunnel' ? 5432 : info.hostPort ?? 5432;
  return `postgresql://${auth}@${host}:${port}/${info.database}`;
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-dim)', maxWidth: '72ch' }}>{children}</p>;
}

export function DatabaseConnectionPanel({ host }: { host: string }) {
  const [mode, setMode] = useState<Mode>('tunnel');
  const query = useQuery({ queryKey: ['db-connection'], queryFn: dbConnectionApi.get });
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

  const port = info.hostPort;
  const uri = uriFor(info, mode, mode === 'tunnel' ? 'localhost' : host);

  return (
    <div className="space-y-4">
      <Lead>Point Prisma, Drizzle, psql, a migration tool or a BI client straight at this project's PostgreSQL.</Lead>

      <Segmented label="Connect from" options={MODE_OPTIONS} value={mode} onChange={setMode} />

      {mode === 'tunnel' && (
        <div className="space-y-2">
          <Lead>
            The database only listens on the server's loopback interface. Open a tunnel, then connect to{' '}
            <span className="mono">localhost:5432</span> as if the database were local.
          </Lead>
          <CodeBlock
            value={`ssh -N -L 5432:localhost:${port ?? '<DB_PORT>'} user@${host}`}
            label="Open the tunnel"
            language="bash"
            size="sm"
            maxHeight={120}
          />
          {port === null && (
            <Caution>
              This project predates per-project port allocation, so Docker picked a random one. Find it with{' '}
              <span className="mono">docker compose -p &lt;project&gt; port db 5432</span>, or recreate the project to
              get a stable port.
            </Caution>
          )}
        </div>
      )}

      {mode === 'direct' && (
        <Caution>
          Only works once you set <span className="mono">DB_BIND=0.0.0.0</span> in the project's{' '}
          <span className="mono">.env.prod</span> and recreate the stack. The Postgres password is then the only thing
          between the internet and every row: restrict the port to known addresses at the firewall first.
          {info.publiclyBound && <strong style={{ color: 'var(--amber)' }}> This project is currently bound to {info.bind}.</strong>}
        </Caution>
      )}

      {mode === 'internal' && (
        <Lead>For a container on this project's Docker network, such as a worker you run alongside it. Unreachable from anywhere else.</Lead>
      )}

      <CredentialList
        title="Credentials"
        items={[
          { label: 'Connection string', value: uri, secret: true },
          { label: 'Database', value: info.database },
          { label: 'User', value: info.user },
          { label: 'Password', value: info.password, secret: true },
        ]}
      />

      <p className="text-[11.5px]" style={{ color: 'var(--text-mute)' }}>
        This is the owner role: row level security does not apply to it. Keep the connection string server side, like
        the secret API key.
      </p>
    </div>
  );
}
