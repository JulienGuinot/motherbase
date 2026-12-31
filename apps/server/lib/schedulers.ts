import cron from 'node-cron';

/** Minimal handle a scheduler returns so we can cancel it. */
export interface ScheduledTask {
  stop(): void;
}

/**
 * Pluggable cron scheduler. Production uses node-cron; tests inject a fake that
 * captures the callback and fires it deterministically (no real time).
 */
export interface Scheduler {
  schedule(cronExpr: string, fn: () => void): ScheduledTask;
}

export const nodeCronScheduler: Scheduler = {
  schedule(cronExpr, fn) {
    return cron.schedule(cronExpr, fn);
  },
};

/** How often a queue worker looks for work: right after some, and once the queue has stayed empty. */
export const BUSY_POLL_MS = 2_000;
export const IDLE_POLL_MS = 60_000;

interface QueuePollerOptions {
  /** One pass over the queue. False when there was nothing to do. */
  pass: () => Promise<boolean>;
  onError: (error: unknown) => void;
  /** False keeps the busy pace, for a worker whose wake-up signal is down. */
  mayBackOff?: () => boolean;
}

/**
 * Polls a durable queue, each empty pass doubling the wait up to IDLE_POLL_MS.
 * Whoever queues work calls `wake`, so the wait only delays what nobody
 * announces: a retry falling due, or a lease left by a worker that died.
 */
export class QueuePoller {
  private timer: NodeJS.Timeout | null = null;
  private delayMs = BUSY_POLL_MS;
  private started = false;
  private running = false;
  private woken = false;

  constructor(private readonly options: QueuePollerOptions) {}

  get active(): boolean {
    return this.started;
  }

  start(): void {
    this.started = true;
    this.delayMs = BUSY_POLL_MS;
    this.arm();
  }

  stop(): void {
    this.started = false;
    this.woken = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Look for work now, and go back to the busy pace. */
  wake(): void {
    if (!this.started) return;
    this.delayMs = BUSY_POLL_MS;
    // The pass under way may have looked already: run another one after it.
    if (this.running) this.woken = true;
    else void this.tick();
  }

  private async tick(): Promise<void> {
    // A wake can arrive just before the scheduled pass.
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.started || this.running) return;
    let idle = false;
    this.running = true;
    try {
      idle = !(await this.options.pass());
    } catch (error) {
      this.options.onError(error);
    } finally {
      this.running = false;
    }
    if (!this.started) return;
    if (this.woken) {
      this.woken = false;
      return this.tick();
    }
    const backOff = idle && (this.options.mayBackOff?.() ?? true);
    this.delayMs = backOff ? Math.min(this.delayMs * 2, IDLE_POLL_MS) : BUSY_POLL_MS;
    this.arm();
  }

  /** One timer at a time. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), this.delayMs);
    this.timer.unref();
  }
}
