import { describe, expect, it } from 'vitest';
import { PROJECT_SERVICES, runningServices } from './project-services';

describe('runningServices', () => {
  it('leaves out the services the project does without, and only them', () => {
    expect(runningServices({ edgeRuntime: true, minio: true })).toEqual(PROJECT_SERVICES);
    expect(runningServices({ edgeRuntime: false, minio: true }).map(s => s.service)).toEqual(['api', 'db', 'minio']);
    expect(runningServices({ edgeRuntime: true, minio: false }).map(s => s.service)).toEqual(['api', 'db', 'edge-runtime']);
  });
});
