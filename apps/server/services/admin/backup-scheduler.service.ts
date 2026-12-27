import BaseContext from '../../context/base-context';
import { errorMessage } from '../../lib/errors';
import { logActivity } from '../../lib/activity-log';
import type { BackupScheduleConfig } from './backup.service';
import type { VerifyResult } from './backup-verify';
import { nodeCronScheduler, type ScheduledTask, type Scheduler } from '../../lib/schedulers';
import { computeNextRun } from '../../helpers/cron.helper';
import type { JobTrigger } from './job-ledger.service';
import { windowFor, type JobDescriptor } from './job-inventory.service';

export interface BackupRunSummary {
  ran: boolean;
  file?: string;
  offsite: boolean;
  uploaded: boolean;
  prunedLocal: string[];
  prunedRemote: string[];
  /** The test restore this run made, when one was due. */
  verified?: VerifyResult;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * App-level scheduler for automatic database backups. pg_cron can't run
 * pg_dump (a shell command), so this runs in-process via node-cron. Each tick:
 *   backupDatabase → pruneLocal → (offsite) upload → pruneRemote → (when due) test restore.
 * Local pruning comes first: a destination that is down must not fill the disk.
 * Overlapping runs are skipped. The schedule is rebuilt live on config change.
 */
export class BackupSchedulerService extends BaseContext {
  // Overridable in tests to fire ticks deterministically.
  protected scheduler: Scheduler = nodeCronScheduler;

  private task: ScheduledTask | null = null;
  private running = false;
  private lastError: string | null = null;
  private lastRunAt: string | null = null;

  /** Start the schedule when enabled. Safe to call repeatedly. */
  async start(): Promise<void> {
    this.stop();
    const cfg = await this.di.BackupService.config();
    if (!cfg.enabled) return;
    this.task = this.scheduler.schedule(cfg.cron, () => {
      void this.runOnce().catch(err => {
        logActivity('error', 'job', `[backup] run failed: ${errorMessage(err)}`);
      });
    });
  }

  stop(): void {
    this.task?.stop();
    this.task = null;
  }

  /** Rebuild the schedule after a config change. */
  async reschedule(): Promise<void> {
    await this.start();
  }

  isScheduled(): boolean {
    return this.task !== null;
  }

  /**
   * Execute one backup cycle. Guards against overlapping runs (a slow dump must
   * not stack). Returns a summary; used by both the tick and the manual /run.
   */
  async runOnce(trigger: JobTrigger = 'schedule'): Promise<BackupRunSummary> {
    if (this.running) {
      return { ran: false, offsite: false, uploaded: false, prunedLocal: [], prunedRemote: [] };
    }
    this.running = true;
    try {
      return await this.di.JobLedgerService.record('backup', () => this.runCycle(), trigger);
    } finally {
      this.running = false;
    }
  }

  /** One backup cycle, with the in-memory status fields the /status route reads. */
  private async runCycle(): Promise<BackupRunSummary> {
    try {
      const cfg: BackupScheduleConfig = await this.di.BackupService.config();
      const result = await this.di.BackupService.backupDatabase();
      const prunedLocal = await this.di.BackupService.pruneLocal(cfg.retention);
      let uploaded = false;
      if (cfg.offsite) {
        const up = await this.di.BackupService.uploadBackup(result.file.path, result.file.name);
        uploaded = !up.skipped;
      }
      const prunedRemote = cfg.offsite ? await this.di.BackupService.pruneRemote(cfg.retention) : [];
      const verified = (await this.verifyIsDue(cfg.verifyDays)) ? await this.verify(result.file.name) : undefined;
      this.lastRunAt = new Date().toISOString();
      this.lastError = null;
      return {
        ran: true,
        file: result.file.name,
        offsite: cfg.offsite,
        uploaded,
        prunedLocal,
        prunedRemote,
        ...(verified ? { verified } : {}),
      };
    } catch (err) {
      this.lastError = errorMessage(err);
      this.lastRunAt = new Date().toISOString();
      throw err;
    }
  }

  /** Counted from the last attempt that worked, so a failure is tried again the next night. */
  private async verifyIsDue(days: number): Promise<boolean> {
    if (!days) return false;
    const runs = await this.di.JobLedgerService.list({ job: 'backup-verify', limit: 20 }).catch(() => []);
    const last = runs.find(run => run.status === 'ok');
    // A slack hour: a daily job never starts at exactly the same second twice.
    return !last || Date.now() - Date.parse(last.startedAt) >= days * DAY_MS - 60 * 60 * 1000;
  }

  /** Its own ledger entry, so an unusable dump raises its own alert. */
  async verify(name: string, trigger: JobTrigger = 'schedule'): Promise<VerifyResult> {
    return this.di.JobLedgerService.record('backup-verify', () => this.di.BackupService.verifyBackup(name), trigger);
  }

  status() {
    return {
      scheduled: this.isScheduled(),
      running: this.running,
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
    };
  }

  /** @see DescribesJob. Forces one backup, the same cycle the timer runs. */
  async runNow(): Promise<unknown> {
    return this.runOnce('manual');
  }

  /** @see JobInventoryService. `backup` is the key this writes to the ledger. */
  async describe(): Promise<JobDescriptor[]> {
    const cfg = await this.di.BackupService.config().catch(() => null);
    const schedule = cfg?.cron ?? null;
    return [
      {
        id: 'backup',
        name: 'Automatic backup',
        kind: 'platform',
        schedule,
        enabled: !!cfg?.enabled,
        scheduled: this.isScheduled(),
        running: this.running,
        nextRunAt: this.isScheduled() && schedule ? computeNextRun(schedule) : null,
        maxIntervalMs: windowFor(schedule),
        definition: {
          does:
            'Dumps the database on its cadence, prunes dumps past the retention window, copies the dump and the changed files off-site, and regularly restores the newest dump into a scratch database to prove it works.',
          source: 'apps/server/services/admin/backup-scheduler.service.ts',
          settingsHref: '/database/backups',
        },
        runnable: true,
        configurable: false,
        lastRunAt: this.lastRunAt,
        lastStatus: this.lastRunAt ? (this.lastError ? 'error' : 'ok') : null,
        lastError: this.lastError,
      },
    ];
  }
}
