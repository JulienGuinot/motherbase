import { ChevronDown, HardDrive } from 'lucide-react';
import type { ProjectBlueprint } from '@/features/projects/hooks/useProjectBlueprint';
import { joinList, originError, splitList } from '@/shared/lib/list-values';
import { ListInput } from '@/shared/ui/ListInput';
import { Toggle } from '@/shared/ui/Toggle';
import { FieldHint, FieldLabel, IconInput, SectionHeading } from './fields';

export function AdvancedSection({ blueprint, busy }: { blueprint: ProjectBlueprint; busy: boolean }) {
  const { storageDomain, minio, corsOrigins } = blueprint;

  return (
    <details className="group border-t hairline-strong pt-6">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 [&::-webkit-details-marker]:hidden">
        <SectionHeading title="03 · Advanced" description="Where files are stored, storage routing and browser origins." />
        <ChevronDown size={16} className="shrink-0 transition-transform group-open:rotate-180" style={{ color: 'var(--text-mute)' }} />
      </summary>

      <div className="mt-5 grid gap-5">
        <div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[12px]" style={{ color: 'var(--text-dim)', fontWeight: 500 }}>Run MinIO for file storage</span>
            <Toggle checked={minio} onChange={blueprint.setMinio} disabled={busy} ariaLabel="Run MinIO for file storage" />
          </div>
          <FieldHint>
            Off, the API stores and serves files from its own volume: one container and 256 MB less, for a project with
            few or small files. It cannot be changed after creation.
          </FieldHint>
        </div>

        {minio && <label className="block">
          <FieldLabel label="Storage domain" aside={storageDomain ? 'custom' : 'default'} />
          <IconInput
            icon={HardDrive}
            value={storageDomain}
            onChange={event => blueprint.setStorageDomain(event.target.value)}
            placeholder={blueprint.effectiveStorage || 'storage.example.com'}
            disabled={busy}
          />
          <FieldHint>Leave blank to use the storage route shown in the manifest.</FieldHint>
        </label>}

        <label htmlFor="blueprint-cors-origins" className="block">
          <FieldLabel label="Extra CORS origins" aside={corsOrigins ? 'custom' : 'optional'} />
          <ListInput
            id="blueprint-cors-origins"
            value={splitList(corsOrigins)}
            onChange={origins => blueprint.setCorsOrigins(joinList(origins))}
            placeholder="https://app.example.com"
            disabled={busy}
            mono
            validate={originError}
          />
          <FieldHint>Press Enter after each origin. The API domain is always allowed.</FieldHint>
        </label>
      </div>
    </details>
  );
}
