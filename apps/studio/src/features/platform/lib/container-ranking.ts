import { serviceLabel } from '@/shared/lib/project-services';

export interface ContainerUsage {
  project: string | null;
  service: string | null;
  cpuPercent: number;
  memUsed: number;
}

/**
 * The busiest containers on one measure, as rows for a horizontal bar chart:
 * `demo · Database` and its value, largest first, idle ones left out. A
 * container belongs to a project, so the project leads the name.
 */
export function rankContainers(containers: ContainerUsage[], field: 'cpuPercent' | 'memUsed', limit = 8) {
  return containers
    .filter(c => c[field] > 0)
    .sort((a, b) => b[field] - a[field])
    .slice(0, limit)
    .map(c => ({ name: `${c.project ?? 'platform'} · ${serviceLabel(c.service)}`, value: c[field] }));
}
