'use client';

import { useQuery } from '@tanstack/react-query';
import { usePlatformConnectInfo } from '@/features/platform/hooks/usePlatform';
import { DestroyProjectSection } from '@/features/platform/components/backend-control/DestroyProjectSection';
import { ReleaseSection } from '@/features/platform/components/backend-control/ReleaseSection';
import { ResourceQuotaSection } from '@/features/platform/components/backend-control/ResourceQuotaSection';
import { RuntimeServicesSection } from '@/features/platform/components/backend-control/RuntimeSection';
import { SettingsSection } from '@/features/settings/components/SettingsSection';
import { platform } from '@/shared/lib/api';
import { project } from '@/shared/lib/project';
import CopyButton from '@/shared/ui/CopyButton';
import { Note, SettingRow } from '@/shared/ui/Row';
import { Section } from '@/shared/ui/Section';

function Mono({ children }: { children: string }) {
  return <span className="mono break-all text-[12px]">{children}</span>;
}

/** The project's identity, its optional services, its resources and the way out. */
export function GeneralSection() {
  const pid = project.get();
  // The project's real public API URL (built server-side from BASE_HOST), not the
  // console proxy origin. Same source as the Connect page.
  const connectQ = usePlatformConnectInfo();
  const apiUrl = connectQ.data?.apiUrl;
  // Read-only here: changing it recreates the stack, from the projects list.
  const configQ = useQuery({
    queryKey: ['platform-project-config', pid],
    queryFn: () => platform.projectConfig(pid!),
    enabled: !!pid,
    retry: false,
  });
  // Same key as the Runtime section below.
  const optionsQ = useQuery({
    queryKey: ['platform-runtime-options', pid],
    queryFn: () => platform.projectRuntimeOptions(pid!),
    enabled: !!pid,
  });

  if (!pid) {
    return (
      <SettingsSection slug="general">
        <Note>Open a project to see its settings.</Note>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection slug="general" description="What this project is, what it runs, and how much of the server it may use.">
      <Section title="Project" bodyClassName="space-y-3">
        <SettingRow label="Project ID" hint="Used by the CLI and in the console's URLs.">
          <div className="flex items-center gap-2"><Mono>{pid}</Mono><CopyButton value={pid} /></div>
        </SettingRow>
        <SettingRow label="API URL" hint="The public endpoint clients call.">
          {apiUrl ? <div className="flex items-center gap-2"><Mono>{apiUrl}</Mono><CopyButton value={apiUrl} /></div> : <span className="text-[12px]" style={{ color: 'var(--text-mute)' }}>…</span>}
        </SettingRow>
      </Section>

      <ReleaseSection pid={pid} />
      <RuntimeServicesSection pid={pid} />
      <ResourceQuotaSection pid={pid} />

      {configQ.data && (
        <Section
          title="Deployment"
          description="Set when the project was created. Changing them recreates the stack, so they are edited from the projects list: Project configuration, on this project's card."
          bodyClassName="space-y-3"
        >
          <SettingRow label="API domain"><Mono>{configQ.data.domain}</Mono></SettingRow>
          {optionsQ.data?.minio !== false && (
            <SettingRow label="Storage domain"><Mono>{configQ.data.storageDomain}</Mono></SettingRow>
          )}
          <SettingRow label="API image"><Mono>{configQ.data.apiImage}</Mono></SettingRow>
          <SettingRow label="Certificate resolver"><Mono>{configQ.data.certResolver}</Mono></SettingRow>
        </Section>
      )}

      <DestroyProjectSection pid={pid} />
    </SettingsSection>
  );
}
