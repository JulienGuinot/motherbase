import { describe, expect, it } from 'vitest';
import { rankContainers } from '@/features/platform/lib/container-ranking';

const containers = [
  { project: 'demo', service: 'db', cpuPercent: 4, memUsed: 300 },
  { project: 'demo', service: 'api', cpuPercent: 30, memUsed: 100 },
  { project: 'shop', service: 'api', cpuPercent: 0, memUsed: 0 },
  { project: null, service: null, cpuPercent: 2, memUsed: 50 },
];

describe('rankContainers', () => {
  it('ranks by the measure asked for, busiest first, idle containers out', () => {
    expect(rankContainers(containers, 'cpuPercent').map(r => r.value)).toEqual([30, 4, 2]);
    expect(rankContainers(containers, 'memUsed').map(r => r.value)).toEqual([300, 100, 50]);
  });

  it('names each container by project then service', () => {
    const [top] = rankContainers(containers, 'memUsed');
    expect(top.name.startsWith('demo · ')).toBe(true);
    expect(rankContainers(containers, 'cpuPercent').at(-1)?.name.startsWith('platform · ')).toBe(true);
  });

  it('keeps only the first `limit`', () => {
    expect(rankContainers(containers, 'cpuPercent', 1)).toHaveLength(1);
  });
});
