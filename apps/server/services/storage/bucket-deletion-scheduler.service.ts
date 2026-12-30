import BaseContext from '../../context/base-context';
import { errorMessage } from '../../lib/errors';
import { logActivity } from '../../lib/activity-log';
import { BUSY_POLL_MS, IDLE_POLL_MS, QueuePoller } from '../../lib/schedulers';
import type { JobTrigger } from '../admin/job-ledger.service';
import type { JobDescriptor } from '../admin/job-inventory.service';

const JOB_CONCURRENCY = 2;

/** Polls the durable queue; database leases make this safe across replicas. */
export class BucketDeletionSchedulerService extends BaseContext {
  private readonly poller = new QueuePoller({
    // A pass skipped because one is running says nothing about the queue.
    pass: async () => {
      const { ran, claimed } = await this.runOnce();
      return !ran || claimed > 0;
    },
    onError: error => logActivity('error', 'job', `[bucket-deletion] worker failed: ${errorMessage(error)}`),
  });
  private running = false;

  async start(): Promise<void> {
    this.stop();
    await this.runOnce();
    this.poller.start();
  }

  stop(): void {
    this.poller.stop();
  }

  /** A deletion was just queued: do not make it wait for the next poll. */
  wake(): void {
    this.poller.wake();
  }

  async runOnce(trigger: JobTrigger = 'schedule'): Promise<{ ran: boolean; claimed: number }> {
    if (this.running) return { ran: false, claimed: 0 };
    this.running = true;
    try {
      const claimed = await Promise.all(
        Array.from({ length: JOB_CONCURRENCY }, () => this.di.BucketDeletionService.processNext()),
      );
      const result = { ran: true, claimed: claimed.filter(Boolean).length };
      // Recorded only when it did something: this loop polls all day, so a row
      // per empty tick would bury the runs that matter (same call data-retention
      // and the realtime outbox worker make).
      // A manual run records even when it claimed nothing: the operator asked,
      // and "nothing to do" is the answer they came for.
      if (result.claimed || trigger === 'manual') {
        await this.di.JobLedgerService.note('bucket-deletion', 'ok', null, { output: result, trigger });
      }
      return result;
    } catch (error) {
      await this.di.JobLedgerService.note('bucket-deletion', 'failed', errorMessage(error), { trigger });
      throw error;
    } finally {
      this.running = false;
    }
  }

  /**
   * @see JobInventoryService. No cadence window: this loop records a run only
   * when it actually claimed a deletion, so silence means an empty queue, not a
   * dead worker, and a missed-window rule here would page for an idle project.
   */
  describe(): JobDescriptor[] {
    return [
      {
        id: 'bucket-deletion',
        name: 'Bucket deletion worker',
        kind: 'platform',
        schedule: `polls every ${BUSY_POLL_MS / 1000}s, slowing to ${IDLE_POLL_MS / 1000}s when idle`,
        enabled: true,
        scheduled: this.poller.active,
        running: this.running,
        nextRunAt: null,
        maxIntervalMs: null,
        definition: {
          does:
            'Claims buckets marked for deletion and removes their objects in batches, so deleting a large bucket does not block the request that asked for it.',
          source: 'apps/server/services/storage/bucket-deletion-scheduler.service.ts',
          settingsHref: null,
        },
        runnable: true,
        configurable: false,
      },
    ];
  }

  /** @see DescribesJob. Forces one poll, the same one the timer fires. */
  async runNow(): Promise<unknown> {
    return this.runOnce('manual');
  }
}
