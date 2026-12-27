import { promises as fs } from 'fs';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from '../../lib/errors';
import { HttpError } from '../helpers/http-error';
import { MOVING_TAG, releaseTag, releaseVersion, type ProjectImages } from '../lib/release';
import { invalidateUpstream } from '../routes/proxy.routes';
import type { ProjectAdminClient } from './project-admin.client';

type Step = 'backup' | 'switch' | 'check' | 'rollback';

const recordSchema = z.object({
  status: z.enum(['running', 'done', 'failed']),
  step: z.enum(['backup', 'switch', 'check', 'rollback']).optional(),
  error: z.string().optional(),
  /** The dump taken just before, on the project's own backup volume. */
  backup: z.string().optional(),
  /** What the project ran before the last change that succeeded. */
  previous: z.object({ API_IMAGE: z.string(), EDGE_RUNTIME_IMAGE: z.string(), POSTGRES_IMAGE: z.string() }).optional(),
  at: z.string(),
});
type ReleaseRecord = z.infer<typeof recordSchema>;

interface Release {
  /** Null for the moving tag and for an operator's own image: neither names a version. */
  version: string | null;
  image: string;
}

export interface ProjectReleaseView {
  current: Release;
  /** What Update moves the project to: the release this server runs. */
  target: Release;
  /** False for a project running an operator's own API image. */
  managed: boolean;
  updateAvailable: boolean;
  previous: Release | null;
  status: 'idle' | 'running' | 'done' | 'failed';
  step: Step | null;
  error: string | null;
  backup: string | null;
  at: string | null;
}

interface Deps {
  projectsDir: string;
  /** The images of the release this server runs. */
  server: ProjectImages;
  registry: { get(name: string): Promise<{ status: string } | undefined> };
  orchestrator: {
    readImages(name: string): Promise<ProjectImages>;
    switchImages(name: string, images: ProjectImages): Promise<void>;
    update(name: string): Promise<unknown>;
    logsFor(name: string): Promise<{ stdout: string; stderr: string }>;
  };
  admin: Pick<ProjectAdminClient, 'ready' | 'request'>;
  logs?: { push(entry: { level: 'info' | 'warn' | 'error'; source: string; message: string }): void };
  /** The API migrates its database before it listens, so this covers migrations too. */
  readyTimeoutMs?: number;
  pollMs?: number;
}

const release = (images: ProjectImages): Release => ({
  version: releaseVersion(releaseTag(images.API_IMAGE)),
  image: images.API_IMAGE,
});

const LOG_TAIL_CHARS = 4_000;

/**
 * Moves one project from the release it runs to the one this server has.
 *
 * Dump, switch images, wait for the API to answer; if it does not, switch back.
 * A failed migration leaves the database as it was (scripts/run-migrations.js),
 * so the previous release starts on it again. Migrations that did succeed are
 * not undone by going back: releases only add to the schema, and the dump is
 * there for the day one does not.
 *
 * Runs in the background, because a large dump outlives a proxy's timeout.
 * `<project>/release.json` says where it is and what to go back to; setup.sh
 * reads the same file so it never deletes an image a project can return to.
 */
export class ProjectReleaseService {
  private readonly jobs = new Set<string>();

  constructor(private deps: Deps) {}

  isBusy(project: string): boolean {
    return this.jobs.has(project);
  }

  async view(project: string): Promise<ProjectReleaseView> {
    // Asked before the record is read: a job that ends in between has written its result.
    const active = this.jobs.has(project);
    const [images, record] = await Promise.all([this.deps.orchestrator.readImages(project), this.read(project)]);
    // A record still marked running belongs to a Console that stopped midway.
    const interrupted = record?.status === 'running' && !active;
    const managed = releaseTag(images.API_IMAGE) !== null;
    return {
      current: release(images),
      target: release(this.deps.server),
      managed,
      updateAvailable: managed && images.API_IMAGE !== this.deps.server.API_IMAGE,
      previous: record?.previous ? release(record.previous) : null,
      status: interrupted ? 'failed' : record?.status ?? 'idle',
      step: record?.status === 'running' && !interrupted ? record.step ?? null : null,
      error: interrupted ? 'The Console restarted during the update. Run it again.' : record?.error ?? null,
      backup: record?.backup ?? null,
      at: record?.at ?? null,
    };
  }

  async update(project: string): Promise<ProjectReleaseView> {
    const images = await this.deps.orchestrator.readImages(project);
    if (releaseTag(images.API_IMAGE) === null) {
      return this.begin(project, async () => { await this.deps.orchestrator.update(project); });
    }
    return this.begin(project, () => this.move(project, images, this.deps.server));
  }

  /** Back to what the project ran before its last update. */
  async rollback(project: string): Promise<ProjectReleaseView> {
    const [images, record] = await Promise.all([this.deps.orchestrator.readImages(project), this.read(project)]);
    if (!record?.previous) throw new HttpError(409, 'this project has no earlier release to go back to');
    const { previous } = record;
    return this.begin(project, () => this.move(project, images, previous));
  }

  /** Mark the project busy, then run the job without holding the request open. */
  private async begin(project: string, job: () => Promise<void>): Promise<ProjectReleaseView> {
    if (this.jobs.has(project)) throw new HttpError(409, 'an update of this project is already running');
    this.jobs.add(project);
    try {
      // Nothing can be dumped, or checked afterwards, while the project is down.
      const running = (await this.deps.registry.get(project))?.status === 'running';
      if (!running) throw new HttpError(409, 'start the project first: an update backs up its database and checks that it answers');
      await this.write(project, { status: 'running', error: undefined, backup: undefined });
    } catch (error) {
      this.jobs.delete(project);
      throw error;
    }
    void job()
      .then(() => this.write(project, { status: 'done', step: undefined }))
      .catch(async (error: unknown) => {
        this.log('error', `update of ${project} failed: ${errorMessage(error)}`);
        await this.write(project, { status: 'failed', step: undefined, error: errorMessage(error) });
      })
      .catch((error: unknown) => this.log('error', `could not record the update of ${project}: ${errorMessage(error)}`))
      .finally(() => this.jobs.delete(project));
    return this.view(project);
  }

  private async move(project: string, from: ProjectImages, to: ProjectImages): Promise<void> {
    await this.write(project, { step: 'backup' });
    const file = `motherbase-before-update-${new Date().toISOString().replace(/[:.]/g, '-')}.sql`;
    const { file: dump } = await this.deps.admin.request<{ file: { name: string } }>(project, 'POST', '/backups', { file });
    await this.write(project, { step: 'switch', backup: dump.name });
    this.log('info', `updating ${project}: ${from.API_IMAGE} to ${to.API_IMAGE}, database saved as ${dump.name}`);

    try {
      await this.apply(project, to);
    } catch (error) {
      await this.goBack(project, from, error);
    }
    if (from.API_IMAGE !== to.API_IMAGE) {
      // The moving tag now names another image, so it is nowhere to go back to.
      await this.write(project, { previous: releaseTag(from.API_IMAGE) === MOVING_TAG ? undefined : from });
    }
    this.log('info', `${project} now runs ${to.API_IMAGE}`);
  }

  private async apply(project: string, images: ProjectImages): Promise<void> {
    await this.deps.orchestrator.switchImages(project, images);
    await this.write(project, { step: 'check' });
    const deadline = Date.now() + (this.deps.readyTimeoutMs ?? 5 * 60_000);
    for (;;) {
      // The address resolved before the switch may be the old container's.
      invalidateUpstream(project);
      if (await this.deps.admin.ready(project)) return;
      if (Date.now() > deadline) throw new Error('its API did not answer in time');
      await new Promise(resolve => setTimeout(resolve, this.deps.pollMs ?? 3_000));
    }
  }

  /** Always throws: the update failed, whether or not the project is back up. */
  private async goBack(project: string, images: ProjectImages, cause: unknown): Promise<never> {
    // Read before the containers are replaced: this is where the reason is.
    const { stdout, stderr } = await this.deps.orchestrator.logsFor(project).catch(() => ({ stdout: '', stderr: '' }));
    this.log('error', `${project} did not start on the new release: ${errorMessage(cause)}\n${`${stdout}\n${stderr}`.trim().slice(-LOG_TAIL_CHARS)}`);
    await this.write(project, { step: 'rollback' });
    try {
      await this.apply(project, images);
    } catch (error) {
      throw new Error(`The update failed (${errorMessage(cause)}), and so did going back: ${errorMessage(error)}. The cause is in Platform logs.`);
    }
    throw new Error(`The update failed and was undone: ${errorMessage(cause)}. The cause is in Platform logs.`);
  }

  private file(project: string): string {
    return path.join(this.deps.projectsDir, project, 'release.json');
  }

  private async read(project: string): Promise<ReleaseRecord | null> {
    try {
      return recordSchema.parse(JSON.parse(await fs.readFile(this.file(project), 'utf8')));
    } catch {
      return null;
    }
  }

  private async write(project: string, patch: Partial<ReleaseRecord>): Promise<void> {
    const next = { status: 'running', ...(await this.read(project)), ...patch, at: new Date().toISOString() };
    // Renamed into place: a poll must never read a half-written record.
    const draft = `${this.file(project)}.tmp`;
    await fs.writeFile(draft, JSON.stringify(next, null, 2));
    await fs.rename(draft, this.file(project));
  }

  private log(level: 'info' | 'error', message: string): void {
    this.deps.logs?.push({ level, source: 'updates', message });
  }
}
