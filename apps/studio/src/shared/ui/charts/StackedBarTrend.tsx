'use client';

import dynamic from 'next/dynamic';
import type StackedBarTrendImpl from '@/shared/ui/charts/StackedBarTrend.impl';

/** Lazy boundary in front of recharts. See AreaTrend for why. */
const LazyStackedBarTrend = dynamic(() => import('@/shared/ui/charts/StackedBarTrend.impl'), {
  ssr: false,
  loading: () => <div className="shimmer h-full" />,
});

/** Sized outside the lazy boundary so the placeholder holds the chart's height. */
function StackedBarTrend(props: Parameters<typeof StackedBarTrendImpl>[0]) {
  return (
    <div style={{ height: props.height ?? 180 }}>
      <LazyStackedBarTrend {...props} />
    </div>
  );
}

export type { StackedSeries } from '@/shared/ui/charts/StackedBarTrend.impl';
export default StackedBarTrend;
