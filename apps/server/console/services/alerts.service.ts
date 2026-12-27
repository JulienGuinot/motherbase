import { errorMessage } from '../../lib/errors';
import { OutboundHttpClient, type OutboundHttpClientLike } from '../../services/http/outbound-http-client.service';
import type { ConsoleMailService } from './console-mail.service';
import type { PlatformMetricsService, ProjectUsage } from './metrics.service';
import type { ProjectAdminClient } from './project-admin.client';
import type { PlatformSettings } from './settings.service';

const DEFAULT_CPU_THRESHOLD = 85;
const DEFAULT_MEM_THRESHOLD = 85;
const DEFAULT_DISK_THRESHOLD = 90;

/** Checks run every 30 s. Four in a row is two minutes: longer than a restart or a spike. */
const SUSTAINED_CHECKS = 4;
const REMINDER_MS = 24 * 60 * 60_000;
const JOB_CHECK_MS = 5 * 60_000;
/** A new project migrates an empty database before it answers for the first time. */
const FIRST_BOOT_MS = 10 * 60_000;

/** One thing that is wrong now. `key` identifies it from one check to the next. */
export interface PlatformAlert {
  key: string;
  kind: 'project_down' | 'disk_full' | 'job_failed' | 'server_backup_failed' | 'resources';
  project: string | null;
  title: string;
  detail: string;
  /** How many checks in a row must see it before anyone is told. */
  after: number;
}

/** One entry of a project's GET /jobs/alerts, as far as this service reads it. */
interface ProjectJobAlert {
  kind: string;
  job: string;
  message: string;
}

interface AlertState {
  alert: PlatformAlert;
  seen: number;
  missed: number;
  notifiedAt: number | null;
}

interface RegistryProject {
  name: string;
  status: string;
  createdAt?: string;
  branch?: unknown;
}

export interface AlertsDeps {
  settings: { load(): Promise<PlatformSettings> };
  metrics: Pick<PlatformMetricsService, 'perProject' | 'hostDisk'>;
  registry: { list(): Promise<RegistryProject[]> };
  orchestrator: { readMeteredLimits(project: string): Promise<any> };
  admin: Pick<ProjectAdminClient, 'ready' | 'request'>;
  /** A project being updated is expected to be unreachable for a while. */
  releases: { isBusy(project: string): boolean };
  serverBackup: { view(): Promise<{ lastArchiveError: string | null }> };
  mail: Pick<ConsoleMailService, 'configured' | 'send'>;
  /** Who is mailed when no recipient is set. */
  adminEmail: () => string | undefined;
  logs?: { push(entry: { level: 'warn' | 'error'; source: string; message: string }): void };
  httpClient?: OutboundHttpClientLike;
  now?: () => number;
}

const threshold = (value: string | undefined, fallback: number) => Number(value) || fallback;

/** What the console's banner and the alerts below both compare a project to. */
export function resourceThresholds(settings: Pick<PlatformSettings, 'alertCpuThreshold' | 'alertMemThreshold'>) {
  return {
    cpu: threshold(settings.alertCpuThreshold, DEFAULT_CPU_THRESHOLD),
    memory: threshold(settings.alertMemThreshold, DEFAULT_MEM_THRESHOLD),
  };
}

const usagePercent = (usage: ProjectUsage) => ({
  cpu: usage.cpuLimit ? usage.cpuPct ?? 0 : usage.cpuPercent,
  mem: usage.memLimitBytes ? usage.memPct ?? 0 : usage.memPercent,
});

/** A body Discord and Slack render as text; any other endpoint gets plain JSON. */
export function webhookBody(url: string, alert: PlatformAlert, resolved: boolean, at: string): string {
  const text = `${resolved ? '✅ Resolved' : '⚠️'} ${alert.title}\n${alert.detail}`;
  if (url.includes('discord.com/api/webhooks')) return JSON.stringify({ content: text });
  if (url.includes('hooks.slack.com')) return JSON.stringify({ text });
  return JSON.stringify({ kind: alert.kind, project: alert.project, title: alert.title, detail: alert.detail, resolved, at });
}

/**
 * Tells the operator what is broken, by webhook and by email: a project that
 * stopped answering, a server disk filling up, a backup or scheduled job that
 * failed, a project at its CPU or memory limit.
 *
 * Each problem is announced once, again every day while it lasts, and once when
 * it is over. What was announced is kept in memory: a restarted Console says
 * again what is still wrong, which beats staying silent about it.
 */
export class AlertsService {
  private readonly states = new Map<string, AlertState>();
  private readonly jobs = new Map<string, { at: number; alerts: PlatformAlert[] }>();
  private readonly httpClient: OutboundHttpClientLike;
  private timer?: ReturnType<typeof setInterval>;
  private checking = false;

  constructor(private readonly deps: AlertsDeps) {
    this.httpClient = deps.httpClient ?? new OutboundHttpClient();
  }

  start(intervalMs = 30_000) {
    this.timer = setInterval(() => void this.checkOnce().catch(error => this.warn(`alert check failed: ${errorMessage(error)}`)), intervalMs);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private warn(message: string): void {
    this.deps.logs?.push({ level: 'warn', source: 'alerts', message });
  }

  async checkOnce(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const settings = await this.deps.settings.load();
      const recipients = await this.recipients(settings);
      // Nobody to tell: docker stats and the probes would be work for nothing.
      if (!settings.alertWebhookUrl && !recipients.length) return;
      const current = await this.evaluate(settings);
      await this.settle(current, settings.alertWebhookUrl, recipients);
    } finally {
      this.checking = false;
    }
  }

  private async recipients(settings: PlatformSettings): Promise<string[]> {
    if (!(await this.deps.mail.configured())) return [];
    const chosen = settings.alertEmails || this.deps.adminEmail() || '';
    return chosen.split(',').map(address => address.trim()).filter(Boolean);
  }

  private async evaluate(settings: PlatformSettings): Promise<PlatformAlert[]> {
    const projects = await this.deps.registry.list();
    const [down, jobs, resources, disk, archive] = await Promise.all([
      this.down(projects),
      this.failedJobs(projects),
      this.resources(projects, settings),
      this.disk(settings),
      this.serverArchive(),
    ]);
    return [...down, ...jobs, ...resources, ...disk, ...archive];
  }

  /** Containers up, API silent. A project stopped on purpose has no container and is not down. */
  private async down(projects: RegistryProject[]): Promise<PlatformAlert[]> {
    const found = await Promise.all(projects.map(async project => {
      if (project.status !== 'running' || this.deps.releases.isBusy(project.name)) return null;
      if (project.createdAt && this.now() - Date.parse(project.createdAt) < FIRST_BOOT_MS) return null;
      if (await this.deps.admin.ready(project.name)) return null;
      return {
        key: `down:${project.name}`,
        kind: 'project_down',
        project: project.name,
        title: `Project "${project.name}" is down`,
        detail: 'Its containers are running and its API has not answered for two minutes. Its logs are in Settings > Diagnostics.',
        after: SUSTAINED_CHECKS,
      } satisfies PlatformAlert;
    }));
    return found.filter(alert => alert !== null);
  }

  /** What each project's own job ledger reports, asked every few minutes and kept while it cannot answer. */
  private async failedJobs(projects: RegistryProject[]): Promise<PlatformAlert[]> {
    const names = new Set(projects.map(project => project.name));
    for (const name of this.jobs.keys()) if (!names.has(name)) this.jobs.delete(name);
    await Promise.all(projects.map(async ({ name, status }) => {
      const known = this.jobs.get(name);
      if (status !== 'running' || (known && this.now() - known.at < JOB_CHECK_MS)) return;
      if (!(await this.deps.admin.ready(name))) return;
      try {
        const { alerts } = await this.deps.admin.request<{ alerts: ProjectJobAlert[] }>(name, 'GET', '/jobs/alerts', undefined, 10_000);
        this.jobs.set(name, {
          at: this.now(),
          alerts: alerts.map(alert => ({
            key: `job:${name}:${alert.kind}:${alert.job}`,
            kind: 'job_failed',
            project: name,
            title: alert.job === 'backup' ? `Backups of "${name}" are failing` : `Project "${name}": ${alert.job} needs attention`,
            detail: alert.message,
            after: 1,
          })),
        });
      } catch (error) {
        this.warn(`could not read the job alerts of ${name}: ${errorMessage(error)}`);
      }
    }));
    return [...this.jobs.values()].flatMap(entry => entry.alerts);
  }

  private async resources(projects: RegistryProject[], settings: PlatformSettings): Promise<PlatformAlert[]> {
    const thresholds = resourceThresholds(settings);
    const limits = Object.fromEntries(await Promise.all(
      projects.map(async ({ name }) => [name, await this.deps.orchestrator.readMeteredLimits(name)] as const),
    ));
    const { projects: usages } = await this.deps.metrics.perProject(limits);
    return usages.flatMap(usage => {
      const { cpu, mem } = usagePercent(usage);
      if (!(usage.project in limits) || (cpu < thresholds.cpu && mem < thresholds.memory)) return [];
      return [{
        key: `resources:${usage.project}`,
        kind: 'resources',
        project: usage.project,
        title: `Project "${usage.project}" is close to its limits`,
        detail: `CPU ${cpu.toFixed(1)}% (alert at ${thresholds.cpu}%), memory ${mem.toFixed(1)}% (alert at ${thresholds.memory}%).`,
        after: SUSTAINED_CHECKS,
      } satisfies PlatformAlert];
    });
  }

  private async disk(settings: PlatformSettings): Promise<PlatformAlert[]> {
    const disk = await this.deps.metrics.hostDisk();
    if (!disk || disk.percent < threshold(settings.alertDiskThreshold, DEFAULT_DISK_THRESHOLD)) return [];
    return [{
      key: 'disk',
      kind: 'disk_full',
      project: null,
      title: `The server disk is ${disk.percent}% full`,
      detail: `${(disk.free / 1024 ** 3).toFixed(1)} GiB left. PostgreSQL stops every project's writes when it runs out.`,
      after: 1,
    }];
  }

  private async serverArchive(): Promise<PlatformAlert[]> {
    const { lastArchiveError } = await this.deps.serverBackup.view();
    if (!lastArchiveError) return [];
    return [{
      key: 'server-archive',
      kind: 'server_backup_failed',
      project: null,
      title: 'The server archive was not copied off-site',
      detail: `${lastArchiveError}. It holds every project's encryption key.`,
      after: 1,
    }];
  }

  private async settle(current: PlatformAlert[], webhookUrl: string | undefined, recipients: string[]): Promise<void> {
    const now = this.now();
    const byKey = new Map(current.map(alert => [alert.key, alert]));
    for (const alert of current) {
      const state = this.states.get(alert.key) ?? { alert, seen: 0, missed: 0, notifiedAt: null };
      this.states.set(alert.key, { ...state, alert, seen: state.seen + 1, missed: 0 });
    }
    for (const [key, state] of this.states) {
      if (byKey.has(key)) {
        const due = state.notifiedAt === null ? state.seen >= state.alert.after : now - state.notifiedAt >= REMINDER_MS;
        if (due && (await this.announce(state.alert, false, webhookUrl, recipients))) state.notifiedAt = now;
        continue;
      }
      state.missed += 1;
      // Never announced: a blip. Announced: gone for as long as it took to believe it.
      if (state.notifiedAt === null) this.states.delete(key);
      else if (state.missed >= state.alert.after) {
        await this.announce(state.alert, true, webhookUrl, recipients);
        this.states.delete(key);
      }
    }
  }

  /** True when at least one channel took it. Otherwise the next check tries again. */
  private async announce(alert: PlatformAlert, resolved: boolean, webhookUrl: string | undefined, recipients: string[]): Promise<boolean> {
    const deliveries: Promise<void>[] = [];
    if (webhookUrl) deliveries.push(this.post(webhookUrl, webhookBody(webhookUrl, alert, resolved, new Date(this.now()).toISOString())));
    if (recipients.length) {
      deliveries.push(this.deps.mail.send({
        to: recipients,
        subject: `[Motherbase] ${resolved ? 'Resolved: ' : ''}${alert.title}`,
        text: resolved ? `This is over.\n\n${alert.detail}` : alert.detail,
      }));
    }
    const results = await Promise.allSettled(deliveries);
    for (const result of results) {
      if (result.status === 'rejected') this.warn(`alert "${alert.title}" was not delivered: ${errorMessage(result.reason)}`);
    }
    return results.some(result => result.status === 'fulfilled');
  }

  private async post(url: string, body: string): Promise<void> {
    const response = await this.httpClient.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    if (!response.ok) throw new Error(`the webhook answered ${response.status}`);
  }
}
