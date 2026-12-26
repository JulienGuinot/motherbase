'use client';

import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, Save, Trash2 } from 'lucide-react';
import { serverBackupApi, type BackupDestination, type BackupDestinationInput } from '@/features/platform/api/server-backup.api';
import { getErrorMessage } from '@/shared/lib/errors';
import { useToast } from '@/shared/lib/toast';
import { confirmDialog } from '@/shared/ui/ConfirmDialog';
import { SettingRow } from '@/shared/ui/Row';
import { Section } from '@/shared/ui/Section';

const QUERY_KEY = ['backup-destination'] as const;
const STORED = '••••••••••••••••';

const FIELDS: { key: keyof BackupDestinationInput; label: string; hint: string; placeholder?: string; secret?: boolean }[] = [
  { key: 'endpoint', label: 'Endpoint', hint: 'Any S3-compatible storage. Blank for AWS S3.', placeholder: 'https://s3.eu-central-003.backblazeb2.com' },
  { key: 'region', label: 'Region', hint: 'As your provider names it', placeholder: 'us-east-1' },
  { key: 'bucket', label: 'Bucket', hint: 'Private, and used for nothing else. Each project gets its own folder.' },
  { key: 'accessKeyId', label: 'Access key ID', hint: 'Needs to list, read, write and delete in that bucket' },
  { key: 'secretAccessKey', label: 'Secret access key', hint: 'Stored encrypted, never shown again', secret: true },
  { key: 'passphrase', label: 'Recovery passphrase', hint: 'Opens the archive of the server\'s keys and accounts. Keep it somewhere other than this server: without it, that archive is unreadable.', secret: true },
];

/** Org > Settings > Backups: one off-site destination for every project of this server. */
export function ServerBackupsTab() {
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: serverBackupApi.get });
  if (query.isPending) return <div className="card h-64 shimmer" />;
  if (query.isError) {
    return (
      <p className="text-[13px]" style={{ color: 'var(--danger)' }}>
        {getErrorMessage(query.error, 'The backup destination could not be loaded')}
      </p>
    );
  }
  // Re-keyed on save, like OrgAiTab: fresh values without an effect that could
  // wipe what is being typed.
  return <Editor key={query.data.updatedAt ?? 'none'} destination={query.data} />;
}

function Editor({ destination }: { destination: BackupDestination }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { configured } = destination;
  const [form, setForm] = useState<BackupDestinationInput>({
    endpoint: destination.endpoint,
    region: destination.region,
    bucket: destination.bucket,
    accessKeyId: destination.accessKeyId,
    secretAccessKey: '',
    passphrase: '',
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  const fail = (title: string) => (error: unknown) =>
    toast.push({ kind: 'error', title, message: getErrorMessage(error) });

  function report({ failed }: { failed: string[] }, done: string) {
    void refresh();
    if (failed.length) {
      toast.push({
        kind: 'error',
        title: `${failed.length} project(s) did not take the change`,
        message: `${failed.join(', ')}. Restart them, then save again.`,
      });
      return;
    }
    toast.push({ kind: 'success', title: done });
  }

  const save = useMutation({
    mutationFn: () => serverBackupApi.save(form),
    onSuccess: result => report(result, 'Backup destination saved'),
    onError: fail('Not saved'),
  });
  const clear = useMutation({
    mutationFn: serverBackupApi.clear,
    onSuccess: result => report(result, 'Off-site copies stopped'),
    onError: fail('Could not remove the destination'),
  });
  const run = useMutation({
    mutationFn: serverBackupApi.run,
    onSuccess: ({ name }) => {
      void refresh();
      toast.push({ kind: 'success', title: 'Server archive copied off-site', message: name });
    },
    onError: error => {
      void refresh();
      fail('Server archive failed')(error);
    },
  });

  const busy = save.isPending || clear.isPending || run.isPending;
  const incomplete = !form.bucket || !form.accessKeyId || (!configured && (!form.secretAccessKey || !form.passphrase));

  async function confirmClear() {
    const confirmed = await confirmDialog({
      title: 'Stop copying backups off-site?',
      description: 'New backups stay on this server only. Copies already in the bucket are kept.',
      confirmLabel: 'Stop copies',
      tone: 'danger',
    });
    if (confirmed) clear.mutate();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <div className="space-y-6">
      <form onSubmit={submit}>
        <Section
          title="Off-site backups"
          description="Where every project copies its nightly database dump and its files. Without a destination, backups stay on this server and are lost with it."
          actions={<span className="chip">{configured ? 'configured' : 'not configured'}</span>}
          bodyClassName="space-y-3"
          footer={
            <>
              {configured && (
                <button type="button" className="btn mr-auto" onClick={() => void confirmClear()} disabled={busy}>
                  <Trash2 size={13} /> Stop copies
                </button>
              )}
              <span className="text-[11px]" style={{ color: 'var(--text-mute)' }}>
                Tests the destination, then restarts each running project&apos;s API.
              </span>
              <button type="submit" disabled={busy || incomplete} className="btn btn-primary">
                <Save size={12} /> {save.isPending ? 'Testing and saving…' : 'Save destination'}
              </button>
            </>
          }
        >
          {FIELDS.map(field => (
            <SettingRow key={field.key} label={field.label} hint={field.hint}>
              <div className="w-full sm:w-72">
                <input
                  type={field.secret ? 'password' : 'text'}
                  autoComplete={field.secret ? 'new-password' : 'off'}
                  value={form[field.key]}
                  onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))}
                  placeholder={field.secret && configured ? STORED : field.placeholder}
                  className="input"
                  aria-label={field.label}
                />
              </div>
            </SettingRow>
          ))}
        </Section>
      </form>

      {configured && (
        <Section title="Server archive" bodyClassName="space-y-3">
          <SettingRow
            label="Keys, accounts and settings"
            hint="Every project's encryption key and the console's own data, encrypted with the recovery passphrase and copied once a day. A restored database needs its key to read its own secrets."
          >
            <button type="button" className="btn" disabled={busy} onClick={() => run.mutate()}>
              <Play size={12} /> {run.isPending ? 'Archiving…' : 'Archive now'}
            </button>
          </SettingRow>
          <p className="text-[12px]" style={{ color: destination.lastArchiveError ? 'var(--danger)' : 'var(--text-mute)' }}>
            {destination.lastArchiveError
              ? `The last archive failed: ${destination.lastArchiveError}`
              : destination.lastArchiveAt
                ? `Last archived ${new Date(destination.lastArchiveAt).toLocaleString()}`
                : 'Not archived yet. The first one is made within the hour.'}
          </p>
        </Section>
      )}
    </div>
  );
}
