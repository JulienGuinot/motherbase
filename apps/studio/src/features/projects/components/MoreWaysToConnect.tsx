'use client';

import { useState } from 'react';
import { ChevronRight, Database, FileCode2, Globe, HardDrive } from 'lucide-react';
import type { DnsCheck } from '@/shared/lib/api';
import { StatusDot } from '@/shared/ui/Badge';
import { Tabs, type TabItem } from '@/shared/ui/Tabs';
import { DatabaseConnectionPanel } from '@/features/projects/components/DatabaseConnectionPanel';
import { DnsChecksPanel } from '@/features/projects/components/DnsChecksPanel';
import { GenerateTypesPanel } from '@/features/projects/components/GenerateTypesPanel';
import { StorageConnectionPanel } from '@/features/projects/components/StorageConnectionPanel';

type Way = 'database' | 'storage' | 'types' | 'dns';

/**
 * Everything past the SDK steps: the database itself, raw S3, generated types
 * and the DNS records. Real, but not what a first-time visitor came to copy,
 * so it stays collapsed under the steps and shows one way at a time.
 */
export function MoreWaysToConnect({ host, dnsChecks }: { host: string; dnsChecks: DnsCheck[] }) {
  const [way, setWay] = useState<Way>('database');

  const ways: TabItem<Way>[] = [
    { id: 'database', label: 'Database', icon: Database },
    { id: 'storage', label: 'Storage (S3)', icon: HardDrive },
    { id: 'types', label: 'TypeScript types', icon: FileCode2 },
  ];
  // No DNS tab on a project with no domain to check.
  if (dnsChecks.length > 0) {
    const allOk = dnsChecks.every(check => check.ok);
    ways.push({ id: 'dns', label: 'DNS', icon: Globe, badge: <StatusDot tone={allOk ? 'success' : 'danger'} size={8} /> });
  }

  return (
    <details className="group card p-0">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 sm:px-5 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} className="shrink-0 transition-transform group-open:rotate-90" style={{ color: 'var(--text-mute)' }} />
        <span className="min-w-0">
          <span className="block text-[13px]" style={{ fontWeight: 600 }}>More ways to connect</span>
          <span className="block text-[12px]" style={{ color: 'var(--text-mute)' }}>
            Direct database access, S3 storage, generated types{dnsChecks.length > 0 ? ' and DNS records' : ''}.
          </span>
        </span>
      </summary>

      <div className="border-t hairline">
        <Tabs items={ways} value={way} onChange={setWay} className="px-2 pt-1 sm:px-3" size="sm" />
        <div className="p-4 sm:p-5">
          {way === 'database' && <DatabaseConnectionPanel host={host} />}
          {way === 'storage' && <StorageConnectionPanel />}
          {way === 'types' && <GenerateTypesPanel />}
          {way === 'dns' && <DnsChecksPanel checks={dnsChecks} />}
        </div>
      </div>
    </details>
  );
}
