'use client';

import { useState } from 'react';
import { Archive, Copy } from 'lucide-react';
import { platformApi } from '@/features/platform/api/platform.api';
import { getErrorMessage } from '@/shared/lib/errors';
import { useToast } from '@/shared/lib/toast';
import { SettingRow } from '@/shared/ui/Row';
import { Section } from '@/shared/ui/Section';
import { WriteButton } from '@/shared/ui/WriteButton';

/**
 * The two backup jobs that are not a snapshot of this database: a secret-free
 * export of the project's structure, and a copy of the database into another
 * one. They lived on a second backups screen under Project Settings, which
 * also edited the same schedule as this page; this page is now the only one.
 */
export function BackupToolsSection() {
  const toast = useToast();
  const [busy, setBusy] = useState<'export' | 'clone' | null>(null);
  const [targetDatabaseUrl, setTargetDatabaseUrl] = useState('');

  const run = async (job: 'export' | 'clone', label: string, fn: () => Promise<unknown>) => {
    setBusy(job);
    try {
      await fn();
      toast.push({ kind: 'success', title: `${label} done` });
    } catch (err) {
      toast.push({ kind: 'error', title: `${label} failed`, message: getErrorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section title="Export and clone" bodyClassName="space-y-3">
      <SettingRow label="Export project" hint="Schema graph, policies and edge functions, without secrets.">
        <WriteButton
          capability="runtime.manage"
          className="btn"
          disabled={busy !== null}
          onClick={() => void run('export', 'Export', () => platformApi.exportBackup())}
        >
          <Archive size={12} /> {busy === 'export' ? 'Exporting…' : 'Export'}
        </WriteButton>
      </SettingRow>
      <SettingRow label="Clone to another database" hint="Backs up this database, then restores it into the target DATABASE_URL. The target's data is replaced.">
        <div className="flex items-center gap-2">
          <input
            value={targetDatabaseUrl}
            onChange={event => setTargetDatabaseUrl(event.target.value)}
            placeholder="postgresql://…"
            aria-label="Target DATABASE_URL"
            className="input mono w-full text-[12px] sm:w-72"
            type="password"
          />
          <WriteButton
            capability="runtime.manage"
            className="btn"
            disabled={busy !== null || !targetDatabaseUrl.trim()}
            onClick={() => void run('clone', 'Clone', () => platformApi.cloneStaging(targetDatabaseUrl.trim()))}
          >
            <Copy size={12} /> {busy === 'clone' ? 'Cloning…' : 'Clone'}
          </WriteButton>
        </div>
      </SettingRow>
    </Section>
  );
}
