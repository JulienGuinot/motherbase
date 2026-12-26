import type { LogBuffer } from '../../lib/log-buffer';
import { errorMessage } from '../../lib/errors';
import type { ProjectHost, ProjectSummary } from './registry.service';

interface WakeDeps {
  registry: {
    get(name: string): Promise<Pick<ProjectSummary, 'name' | 'status' | 'paused'> | undefined>;
    findHost(hostname: string): Promise<ProjectHost | undefined>;
    apiTargets(name: string): Promise<string[]>;
  };
  orchestrator: { start(name: string): Promise<unknown> };
  probe: (url: string) => Promise<boolean>;
  logs?: Pick<LogBuffer, 'push'>;
  timings?: Partial<typeof TIMINGS>;
}

const TIMINGS = {
  /** How long a request waits for its project to answer. */
  timeoutMs: 60_000,
  pollMs: 500,
  /** After a failed start, how long before another request may try again. */
  retryAfterMs: 30_000,
};

export type WakeOutcome =
  | { kind: 'ready'; target: string }
  /** Not a project's address, or a project its operator stopped. */
  | { kind: 'unknown' }
  | { kind: 'unavailable' };

/**
 * Starts a project that auto-pause stopped, when a request arrives for it.
 *
 * Traefik only routes to running containers, so a paused project's address
 * falls through to the Console's catch-all router (see wake-server.ts). The
 * request waits here and is answered by the project itself, late.
 */
export class WakeService {
  private readonly starting = new Map<string, Promise<void>>();
  private readonly failedAt = new Map<string, number>();
  private readonly timings: typeof TIMINGS;

  constructor(private deps: WakeDeps) {
    this.timings = { ...TIMINGS, ...deps.timings };
  }

  async isPaused(hostname: string): Promise<boolean> {
    const host = await this.deps.registry.findHost(hostname);
    return Boolean(host && (await this.deps.registry.get(host.project))?.paused);
  }

  async resolve(hostname: string): Promise<WakeOutcome> {
    const host = await this.deps.registry.findHost(hostname);
    if (!host) return { kind: 'unknown' };
    const deadline = Date.now() + this.timings.timeoutMs;
    let started = false;
    for (;;) {
      const project = await this.deps.registry.get(host.project);
      // Running already: it has just been started, and Traefik has yet to notice.
      if (!project || (project.status !== 'running' && !project.paused)) return { kind: 'unknown' };
      // Read on each round: the pause may have been under way when the request came.
      if (project.paused && !started) {
        try {
          await this.start(project.name);
          started = true;
        } catch {
          return { kind: 'unavailable' };
        }
      }
      const target = await this.reachable(host);
      if (target) return { kind: 'ready', target };
      if (Date.now() + this.timings.pollMs > deadline) return { kind: 'unavailable' };
      await new Promise(resolve => setTimeout(resolve, this.timings.pollMs));
    }
  }

  /** One start per project, however many requests are waiting for it. */
  private start(name: string): Promise<void> {
    const current = this.starting.get(name);
    if (current) return current;
    if (Date.now() - (this.failedAt.get(name) ?? -Infinity) < this.timings.retryAfterMs) {
      return Promise.reject(new Error(`${name} failed to start a moment ago`));
    }
    const started = this.deps.orchestrator.start(name).then(
      () => {
        this.failedAt.delete(name);
        this.log('info', `woke ${name}: a request arrived while it was paused`);
      },
      error => {
        this.failedAt.set(name, Date.now());
        this.log('error', `could not wake ${name}: ${errorMessage(error)}`);
        throw error;
      },
    ).finally(() => this.starting.delete(name));
    this.starting.set(name, started);
    return started;
  }

  private async reachable(host: ProjectHost): Promise<string | undefined> {
    const [targets, health] = host.kind === 'storage'
      ? [[`http://${host.project}-minio-1:9000`], '/minio/health/live']
      : [await this.deps.registry.apiTargets(host.project), '/api/health-check'];
    for (const target of targets) {
      if (await this.deps.probe(`${target}${health}`)) return target;
    }
    return undefined;
  }

  private log(level: 'info' | 'error', message: string): void {
    this.deps.logs?.push({ level, source: 'console', message });
  }
}
