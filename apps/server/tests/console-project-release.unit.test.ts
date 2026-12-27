import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { imagesBeside, imagesForTag, projectImages, releaseTag, releaseVersion, type ProjectImages } from '../console/lib/release';
import { ProjectReleaseService } from '../console/services/project-release.service';

const OLD = imagesForTag('1.5.0-aaa');
const NEW = imagesForTag('1.6.0-bbb');

describe('release tags', () => {
  it('names a version for a release, and none for the moving tag or an own image', () => {
    expect(releaseVersion(releaseTag('motherbase-api:1.6.0-3f2a9c1b7d4e'))).toBe('1.6.0');
    expect(releaseVersion(releaseTag('motherbase-api:1.0.0'))).toBeNull();
    expect(releaseTag('ghcr.io/acme/api:2.0.0')).toBeNull();
  });

  it('never mixes releases inside a project', () => {
    expect(projectImages(new Map([['API_IMAGE', 'motherbase-api:1.5.0-aaa']]))).toEqual(OLD);
    expect(imagesBeside('motherbase-api:1.5.0-aaa', NEW)).toEqual(OLD);
    expect(imagesBeside('ghcr.io/acme/api:2', NEW)).toEqual({ ...NEW, API_IMAGE: 'ghcr.io/acme/api:2' });
  });
});

describe('ProjectReleaseService', () => {
  let projectsDir: string;
  beforeEach(async () => {
    projectsDir = await mkdtemp(path.join(os.tmpdir(), 'mb-release-'));
    await mkdir(path.join(projectsDir, 'shop'));
  });
  afterEach(() => rm(projectsDir, { recursive: true, force: true }));

  function setup({ images = OLD, status = 'running', ready = () => true }: { images?: ProjectImages; status?: string; ready?: (images: ProjectImages) => boolean } = {}) {
    const steps: string[] = [];
    let current = images;
    const orchestrator = {
      readImages: vi.fn(async () => current),
      switchImages: vi.fn(async (_name: string, next: ProjectImages) => { current = next; steps.push(`run ${next.API_IMAGE}`); }),
      update: vi.fn(async () => { steps.push('pull'); }),
      logsFor: vi.fn(async () => ({ stdout: 'migration 42 failed', stderr: '' })),
    };
    const admin = {
      ready: vi.fn(async () => ready(current)),
      request: vi.fn(async (_p: string, _m: string, _path: string, body: { file: string }) => { steps.push('dump'); return { file: { name: body.file } }; }),
    };
    const logs = { push: vi.fn() };
    const service = new ProjectReleaseService({
      projectsDir, server: NEW, registry: { get: async () => ({ status }) }, orchestrator, admin: admin as never, logs, readyTimeoutMs: 30, pollMs: 5,
    });
    const settled = () => vi.waitFor(async () => {
      const view = await service.view('shop');
      if (view.status === 'running') throw new Error('still running');
      return view;
    });
    return { service, steps, admin, logs, settled };
  }

  it('dumps the database, moves to the server release, and can go back', async () => {
    const { service, steps, settled } = setup();
    expect(await service.view('shop')).toMatchObject({ current: { version: '1.5.0' }, target: { version: '1.6.0' }, updateAvailable: true, status: 'idle', previous: null });

    expect((await service.update('shop')).status).toBe('running');
    await expect(service.update('shop')).rejects.toMatchObject({ status: 409 });
    const updated = await settled();
    expect(updated).toMatchObject({ status: 'done', step: null, error: null, updateAvailable: false, current: { version: '1.6.0' }, previous: { version: '1.5.0' } });
    expect(updated.backup).toMatch(/^motherbase-before-update-.*\.sql$/);

    await service.rollback('shop');
    expect(await settled()).toMatchObject({ status: 'done', current: { version: '1.5.0' }, previous: { version: '1.6.0' } });
    expect(steps).toEqual(['dump', `run ${NEW.API_IMAGE}`, 'dump', `run ${OLD.API_IMAGE}`]);
  });

  it('puts the project back when the new release does not answer, and keeps why', async () => {
    const { service, steps, logs, settled } = setup({ ready: images => images.API_IMAGE === OLD.API_IMAGE });
    await service.update('shop');
    const view = await settled();
    expect(view).toMatchObject({ status: 'failed', current: { version: '1.5.0' }, updateAvailable: true, previous: null });
    expect(view.error).toContain('was undone');
    expect(steps).toEqual(['dump', `run ${NEW.API_IMAGE}`, `run ${OLD.API_IMAGE}`]);
    expect(JSON.stringify(logs.push.mock.calls)).toContain('migration 42 failed');
  });

  it('touches nothing when the dump fails', async () => {
    const { service, steps, admin, settled } = setup();
    admin.request.mockRejectedValueOnce(new Error('disk full'));
    await service.update('shop');
    expect(await settled()).toMatchObject({ status: 'failed', error: 'disk full', current: { version: '1.5.0' } });
    expect(steps).toEqual([]);
  });

  it('refuses a stopped project and one with nothing to go back to', async () => {
    await expect(setup({ status: 'stopped' }).service.update('shop')).rejects.toMatchObject({ status: 409 });
    await expect(setup().service.rollback('shop')).rejects.toMatchObject({ status: 409 });
  });

  it('only pulls for an operator image, and never offers it a release', async () => {
    const { service, steps, settled } = setup({ images: { ...OLD, API_IMAGE: 'ghcr.io/acme/api:2' } });
    expect(await service.view('shop')).toMatchObject({ managed: false, updateAvailable: false });
    await service.update('shop');
    expect((await settled()).status).toBe('done');
    expect(steps).toEqual(['pull']);
  });

  it('reports an update the Console did not live to finish', async () => {
    await writeFile(path.join(projectsDir, 'shop', 'release.json'), JSON.stringify({ status: 'running', step: 'switch', at: new Date().toISOString() }));
    const { service } = setup();
    expect(await service.view('shop')).toMatchObject({ status: 'failed', step: null });
    expect(JSON.parse(await readFile(path.join(projectsDir, 'shop', 'release.json'), 'utf8')).step).toBe('switch');
  });
});
