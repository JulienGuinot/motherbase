import { Client } from 'pg';
import { errorMessage } from '../../lib/errors';
import { logActivity } from '../../lib/activity-log';
import BaseContext from '../../context/base-context';
import { REALTIME_OUTBOX_CHANNEL } from './realtime-outbox.service';
import { BUSY_POLL_MS, IDLE_POLL_MS, QueuePoller } from '../../lib/schedulers';
import type { JobTrigger } from '../admin/job-ledger.service';
import type { JobDescriptor } from '../admin/job-inventory.service';

const WORKER_CONCURRENCY = 1;
const MAX_EVENTS_PER_RUN = 100;
// How long to wait before rebuilding the LISTEN connection after it drops. The
// poll goes back to its busy pace meanwhile, so this only affects push latency,
// never correctness.
const LISTEN_RETRY_MS = 2_000;
// A connection whose other end vanished reports no error by itself, and the
// poll trusts it to announce new events. So ask it something now and then.
const LISTEN_CHECK_MS = 30_000;
const LISTEN_CHECK_TIMEOUT_MS = 5_000;

type RunResult = { ran: boolean; claimed: number };

/*
 * This worker delivers; it does not prune. Retention for platform.realtime_outbox
 * lives in DataRetentionService, which is what the operator-facing
 * `realtime.retention` group configures. A second purge used to run from here on
 * an hourly timer with 7/30 days hardcoded and a hard cap of 100 rows, so it
 * both ignored whatever the operator had set and could not keep up with a busy
 * project. One purge, one place, one set of settings.
 */

export class RealtimeOutboxSchedulerService extends BaseContext {
  private readonly poller = new QueuePoller({
    pass: async () => {
      const { ran, claimed } = await this.runOnce();
      return !ran || claimed > 0;
    },
    onError: error => logActivity('error', 'realtime', `[realtime-outbox] worker failed: ${errorMessage(error)}`),
    // Without NOTIFY the poll is the only thing that sees a new event.
    mayBackOff: () => this.listening,
  });
  private listening = false;
  private listenCheck: NodeJS.Timeout | null = null;
  private currentRun: Promise<RunResult> | null = null;
  private listenClient: Client | null = null;
  private listenStopped = false;
  private rerunRequested = false;

  async start(): Promise<void> {
    await this.stop();
    this.listenStopped = false;
    await this.runOnce();
    this.poller.start();
    this.startListener();
  }

  async stop(): Promise<void> {
    this.listenStopped = true;
    this.poller.stop();
    await this.teardownListener();
    await this.currentRun;
  }

  async runOnce(trigger: JobTrigger = 'schedule'): Promise<RunResult> {
    // Coalesce a concurrent trigger (poll tick vs. LISTEN notification) into a
    // follow-up pass instead of dropping it: a NOTIFY that lands mid-drain would
    // otherwise wait for the next poll. FOR UPDATE SKIP LOCKED already makes
    // overlapping claims safe, so the worst case is a redundant empty drain.
    if (this.currentRun) {
      this.rerunRequested = true;
      return { ran: false, claimed: 0 };
    }
    let result: RunResult = { ran: false, claimed: 0 };
    do {
      this.rerunRequested = false;
      const run = this.execute(trigger);
      this.currentRun = run;
      try {
        result = await run;
      } finally {
        this.currentRun = null;
      }
    } while (this.rerunRequested);
    return result;
  }

  /** Open a dedicated connection that LISTENs for outbox NOTIFYs and drains on each. */
  private startListener(): void {
    if (this.listenStopped) return;
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      keepAlive: true,
      query_timeout: LISTEN_CHECK_TIMEOUT_MS,
    });
    this.listenClient = client;

    const onFailure = (error: unknown) => {
      if (this.listenClient !== client) return; // already replaced/torn down
      logActivity('error', 'realtime', `[realtime-outbox] LISTEN connection lost: ${errorMessage(error)}`);
      this.listenClient = null;
      this.stopListenCheck();
      this.poller.wake();
      client.removeAllListeners();
      void client.end().catch(() => {});
      if (!this.listenStopped) setTimeout(() => this.startListener(), LISTEN_RETRY_MS).unref();
    };

    client.on('notification', () => this.poller.wake());
    client.on('error', onFailure);

    client
      .connect()
      .then(() => client.query(`LISTEN ${REALTIME_OUTBOX_CHANNEL}`))
      // Drain anything enqueued during the connect/reconnect gap, when NOTIFYs
      // could not have been observed.
      .then(() => {
        if (this.listenClient !== client) return; // torn down meanwhile
        this.listening = true;
        this.listenCheck = setInterval(() => void client.query('SELECT 1').catch(onFailure), LISTEN_CHECK_MS);
        this.listenCheck.unref();
        this.poller.wake();
      })
      .catch(onFailure);
  }

  private stopListenCheck(): void {
    this.listening = false;
    if (this.listenCheck) clearInterval(this.listenCheck);
    this.listenCheck = null;
  }

  private async teardownListener(): Promise<void> {
    const client = this.listenClient;
    this.listenClient = null;
    this.stopListenCheck();
    if (!client) return;
    client.removeAllListeners();
    try {
      await client.end();
    } catch {
      /* ignore */
    }
  }

  /**
   * A pass is recorded in the job ledger only when it did something or threw.
   * This loop also wakes on every NOTIFY, so a row per pass would be thousands
   * of empty entries burying the ones that matter. Depth of undeliverable events
   * is watched separately, by the dead-letter rule.
   */
  private async execute(trigger: JobTrigger): Promise<RunResult> {
    try {
      const result = await this.drain();
      // A manual run records even on an empty pass: the operator asked, and
      // "the queue was empty" is the answer they came for.
      if (result.claimed || trigger === 'manual') {
        await this.di.JobLedgerService.note('realtime-outbox', 'ok', null, { output: result, trigger });
      }
      return result;
    } catch (error) {
      await this.di.JobLedgerService.note('realtime-outbox', 'failed', errorMessage(error), { trigger });
      throw error;
    }
  }

  private async drain(): Promise<RunResult> {
    let next = 0;
    let claimed = 0;
    const drainWorker = async () => {
      while (next < MAX_EVENTS_PER_RUN) {
        next += 1;
        if (!(await this.di.RealtimeOutboxService.processNext())) return;
        claimed += 1;
      }
    };
    await Promise.all(Array.from({ length: WORKER_CONCURRENCY }, () => drainWorker()));
    return { ran: true, claimed };
  }

  /**
   * @see JobInventoryService. No cadence window, for the same reason as the
   * bucket-deletion worker: an empty outbox records nothing. Undelivered depth
   * is watched by the dead-letter rule instead.
   */
  describe(): JobDescriptor[] {
    return [
      {
        id: 'realtime-outbox',
        name: 'Realtime delivery worker',
        kind: 'platform',
        schedule: `on NOTIFY, and polls every ${BUSY_POLL_MS / 1000}s to ${IDLE_POLL_MS / 1000}s`,
        enabled: true,
        scheduled: this.poller.active,
        running: this.currentRun !== null,
        nextRunAt: null,
        maxIntervalMs: null,
        definition: {
          does:
            'Drains the realtime outbox: delivers queued change events to connected subscribers and retries the ones that failed, up to their retry budget.',
          source: 'apps/server/services/realtime/realtime-outbox-scheduler.service.ts',
          settingsHref: null,
        },
        runnable: true,
        configurable: false,
      },
    ];
  }

  /** @see DescribesJob. Forces one drain, the same one the timer fires. */
  async runNow(): Promise<unknown> {
    return this.runOnce('manual');
  }
}
