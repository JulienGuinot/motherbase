import { useEffect, useMemo, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { usePlatformMetrics } from '@/features/projects/hooks/useProjects';
import { formatBytes, formatClock } from '@/shared/lib/format';
import AreaTrend from '@/shared/ui/charts/AreaTrend';
import BarTrend from '@/shared/ui/charts/BarTrend';
import { getFleetUsageHistory, recordFleetUsage, subscribeFleetUsageHistory } from '@/features/platform/lib/fleet-usage-history';
import { hasPlatformCapability, usePlatformMe } from '@/features/platform/hooks/usePlatformAccess';
import { rankContainers } from '@/features/platform/lib/container-ranking';
import { Section } from '@/shared/ui/Section';

const formatPercent = (v: number) => `${v.toFixed(1)}%`;
/** Axis ticks for a 0–100 share: whole numbers read faster than 25.0%. */
const formatAxisPercent = (v: number) => `${Math.round(v)}%`;

// Fleet-wide CPU/memory: which containers use the most right now, and how the
// fleet average has moved. Extracted from the Projects page so the org-level
// Usage screen and the projects list can both show it. Owns its own metrics
// polling and persisted trend history.
export function FleetUsage() {
  const metricsQ = usePlatformMetrics();
  const me = usePlatformMe();

  const usageHistory = useSyncExternalStore(
    subscribeFleetUsageHistory,
    getFleetUsageHistory,
    getFleetUsageHistory,
  );
  useEffect(() => {
    recordFleetUsage(metricsQ.data?.projects ?? [], metricsQ.dataUpdatedAt);
  }, [metricsQ.data?.projects, metricsQ.dataUpdatedAt]);

  const containers = metricsQ.data?.containers;
  const cpuRanking = useMemo(() => rankContainers(containers ?? [], 'cpuPercent'), [containers]);
  const memRanking = useMemo(() => rankContainers(containers ?? [], 'memUsed'), [containers]);
  const trend = useMemo(
    () => usageHistory.map(h => ({ at: new Date(h.at).toISOString(), cpu: h.cpu, mem: h.mem })),
    [usageHistory],
  );

  const projectCount = metricsQ.data?.projects?.length ?? 0;

  return (
    <Section
      title="Fleet resource usage"
      actions={hasPlatformCapability(me.data, 'users.manage') && (
        <Link href="/settings#notifications" className="btn btn-ghost">
          <AlertTriangle size={12} /> Alerts
        </Link>
      )}
    >
      {projectCount === 0 ? (
        <p className="text-[12px]" style={{ color: 'var(--text-mute)' }}>No running projects to measure yet.</p>
      ) : (
        <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
          <Ranking label="CPU by container" rows={cpuRanking} format={formatPercent} />
          <Ranking label="Memory by container" rows={memRanking} format={formatBytes} />
          {trend.length < 2 ? (
            <p className="text-[12px] md:col-span-2" style={{ color: 'var(--text-mute)' }}>
              Collecting samples: the trend fills in as the fleet is polled (every 5s) and persists across reloads.
            </p>
          ) : (
            <>
              <Trend label="Average CPU" data={trend} yKey="cpu" />
              <Trend label="Average memory" data={trend} yKey="mem" />
            </>
          )}
        </div>
      )}
    </Section>
  );
}

function Ranking({ label, rows, format }: {
  label: string;
  rows: { name: string; value: number }[];
  format: (v: number) => string;
}) {
  return (
    <div>
      <div className="label mb-2">{label}</div>
      {rows.length === 0 ? (
        <p className="text-[12px]" style={{ color: 'var(--text-mute)' }}>Every container is idle.</p>
      ) : (
        <BarTrend data={rows} xKey="name" yKey="value" height={28 * rows.length + 30} format={format} categoryWidth={170} horizontal />
      )}
    </div>
  );
}

/**
 * A fleet average over the persisted samples, as a share of quota (or of the
 * host), on a fixed 0–100% axis so its height says how close the fleet is to full.
 */
function Trend({ label, data, yKey }: {
  label: string;
  data: { at: string; cpu: number; mem: number }[];
  yKey: 'cpu' | 'mem';
}) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <span className="label">{label}</span>
        <span className="text-[13px] tabular-nums" style={{ fontWeight: 600 }}>{formatPercent(data.at(-1)?.[yKey] ?? 0)}</span>
      </div>
      <AreaTrend data={data} xKey="at" yKey={yKey} height={160} format={formatAxisPercent} labelFormat={formatClock} domain={[0, 100]} />
    </div>
  );
}
