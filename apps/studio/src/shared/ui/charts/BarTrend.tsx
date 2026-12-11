'use client';

import dynamic from 'next/dynamic';
import type BarTrendImpl from '@/shared/ui/charts/BarTrend.impl';

/** Lazy boundary in front of recharts. See AreaTrend for why. */
const LazyBarTrend = dynamic(() => import('@/shared/ui/charts/BarTrend.impl'), {
  ssr: false,
  loading: () => <div className="shimmer h-full" />,
}) as typeof BarTrendImpl;

/**
 * The box is sized here, outside the lazy boundary, so the placeholder holds
 * the chart's own height: a fixed 180px placeholder made a 40px chart jump.
 */
export default function BarTrend<T extends object>(props: Parameters<typeof BarTrendImpl<T>>[0]) {
  return (
    <div style={{ height: props.height ?? 180 }}>
      <LazyBarTrend {...props} />
    </div>
  );
}
