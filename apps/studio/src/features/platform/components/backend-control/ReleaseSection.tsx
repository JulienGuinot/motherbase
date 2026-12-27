import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpCircle, Undo2 } from 'lucide-react';
import { platform, type ProjectRelease } from '@/shared/lib/api';
import { getErrorMessage } from '@/shared/lib/errors';
import { useToast } from '@/shared/lib/toast';
import { confirmDialog } from '@/shared/ui/ConfirmDialog';
import { SettingRow } from '@/shared/ui/Row';
import { Section } from '@/shared/ui/Section';

const STEPS: Record<NonNullable<ProjectRelease['step']>, string> = {
  backup: 'Backing up the database…',
  switch: 'Starting the new release…',
  check: 'Waiting for the API to answer…',
  rollback: 'It did not start. Going back to the previous release…',
};

const versionLabel = (release: ProjectRelease['current']) => (release.version ? `v${release.version}` : release.image);

function StatusLine({ release }: { release: ProjectRelease }) {
  if (release.status === 'running') {
    return <p className="text-[12px]" role="status" style={{ color: 'var(--text-dim)' }}>{release.step ? STEPS[release.step] : 'Starting…'}</p>;
  }
  if (release.status === 'failed') {
    return <p className="text-[12px]" role="alert" style={{ color: 'var(--red)' }}>{release.error}</p>;
  }
  if (release.status === 'done' && release.backup) {
    return (
      <p className="text-[12px]" style={{ color: 'var(--text-mute)' }}>
        The database as it was before the last change is in Database &gt; Backups: <span className="mono break-all">{release.backup}</span>
      </p>
    );
  }
  return null;
}

/** The release this project runs, and the way to the server's or back. */
export function ReleaseSection({ pid }: { pid: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['platform-project-release', pid];
  const { data: release } = useQuery({
    queryKey: key,
    queryFn: () => platform.projectRelease(pid),
    refetchInterval: query => (query.state.data?.status === 'running' ? 2000 : false),
  });
  const change = useMutation({
    mutationFn: (run: (id: string) => Promise<ProjectRelease>) => run(pid),
    onSuccess: next => qc.setQueryData(key, next),
    onError: err => toast.push({ kind: 'error', title: getErrorMessage(err) ?? 'Could not start the update' }),
  });
  if (!release) return null;

  const busy = change.isPending || release.status === 'running';
  const update = async () => {
    const confirmed = await confirmDialog({
      title: `Update ${pid} to ${versionLabel(release.target)}?`,
      description: 'Its database is backed up first, then its API restarts on the new release, which takes a minute or two. If it does not answer, the project goes back to the release it runs now.',
      confirmLabel: 'Update',
    });
    if (confirmed) change.mutate(platform.update);
  };
  const rollback = async () => {
    const confirmed = await confirmDialog({
      title: `Go back to ${versionLabel(release.previous!)}?`,
      description: 'The project restarts on its previous release. Its data stays as it is now: nothing written since the update is lost.',
      confirmLabel: 'Go back',
    });
    if (confirmed) change.mutate(platform.rollback);
  };

  return (
    <Section
      title="Version"
      bodyClassName="space-y-3"
      description="Updating the server does not touch this project. It moves when you decide."
    >
      <SettingRow
        label={<span className="mono break-all">{versionLabel(release.current)}</span>}
        hint={release.updateAvailable
          ? `This server has ${versionLabel(release.target)}.`
          : release.managed ? 'The release this server has.' : 'Your own image. Update pulls it again.'}
      >
        <div className="flex flex-wrap justify-end gap-2">
          {release.previous && (
            <button className="btn" disabled={busy} onClick={rollback}>
              <Undo2 size={12} /> Go back to {versionLabel(release.previous)}
            </button>
          )}
          {(release.updateAvailable || !release.managed) && (
            <button className="btn btn-primary" disabled={busy} onClick={update}>
              <ArrowUpCircle size={12} /> Update
            </button>
          )}
        </div>
      </SettingRow>
      <StatusLine release={release} />
    </Section>
  );
}
