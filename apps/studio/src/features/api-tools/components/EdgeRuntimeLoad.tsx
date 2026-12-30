'use client';

import { useEdgeRuntime } from '@/features/api-tools/hooks/useApiTools';

/** How close the shared runtime is to refusing calls, and whether it already has. */
export function EdgeRuntimeLoad() {
  const { data, isLoading, isError } = useEdgeRuntime();
  if (isLoading || isError) return null;

  if (!data) {
    return (
      <div className="border-t hairline px-4 py-2.5 text-[11px]" style={{ color: 'var(--text-mute)' }}>
        The edge runtime is off or not answering.
      </div>
    );
  }

  const memory = data.memoryBudgetMb ? `${data.memoryMb} / ${data.memoryBudgetMb} MB` : `${data.memoryMb} MB`;
  const turnedAway = data.rejected + data.overBudget;

  return (
    <div className="space-y-1 border-t hairline px-4 py-2.5 text-[11px]" style={{ color: 'var(--text-mute)' }}>
      <div className="flex justify-between gap-2 tabular-nums">
        <span>{data.running} / {data.maxWorkers} running</span>
        <span>{memory}</span>
      </div>
      {data.queued > 0 && (
        <div style={{ color: 'var(--amber)' }}>{data.queued} {data.queued === 1 ? 'call' : 'calls'} waiting for a free process</div>
      )}
      {turnedAway > 0 && (
        <div style={{ color: 'var(--red)' }}>
          {turnedAway} {turnedAway === 1 ? 'call' : 'calls'} stopped for lack of capacity since the runtime started
        </div>
      )}
    </div>
  );
}
