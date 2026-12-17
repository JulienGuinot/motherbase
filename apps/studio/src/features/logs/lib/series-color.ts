import type { MetricSample } from '@/features/logs/types';

/**
 * The colour a metric is drawn in, on every Observability page, in custom
 * reports and on the KPI icons alike. One rule, kept in one place:
 *
 * - A metric that IS a failure (errors, error rate) is drawn in --red, because
 *   that is what red means everywhere else in the console.
 * - Every other metric is drawn in --series, one blue. Throughput, latency and
 *   memory are not good or bad by colour: p95 in green read as "healthy" at any
 *   value, requests in amber read as a warning, and the same metric changed
 *   colour from one page to the next.
 */
const FAILURE_FIELDS = new Set<keyof MetricSample>(['errs', 'errorRate']);

export function seriesColor(field: keyof MetricSample & string): string {
  return FAILURE_FIELDS.has(field) ? 'var(--red)' : 'var(--series)';
}
