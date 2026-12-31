import type { EdgeJob, EdgeResult } from './protocol.ts';
import { parseAllowedOrigins, privateDenyList, resolveAddresses } from './fetch_guard.ts';

/**
 * One worker process per distinct function, keyed by the sha256 of its code.
 *
 * Two functions never share a process: that is the property the old isolate
 * gave for free (a fresh isolate per invocation) and the one worth keeping. The
 * trade in the other direction is warmth. A process is reused for the SAME
 * function, so a hot function pays Deno's cold start once rather than on every
 * call, and it is recycled after an idle TTL or an invocation budget so a
 * long-lived worker cannot accumulate state indefinitely.
 *
 * Memory is capped by --v8-flags on the process itself. That is the reason for
 * a process rather than a Web Worker: Deno cannot cap memory per worker, and
 * the memoryLimitMb column has to keep meaning something.
 */

/**
 * The host's outbound proxy settings, and nothing else of its environment.
 *
 * Workers start with `clearEnv`, so on a host whose only way out is a proxy, an
 * `npm:` or `jsr:` import (and any fetch) had no route at all. Deno reads these
 * variables itself, for module downloads and fetch alike; operator code still
 * cannot read them, because `--allow-env` names two other variables only. The
 * fetch guard checks the destination a function asked for, so a proxy changes
 * the route, never what is allowed.
 */
const EGRESS_ENV = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'DENO_CERT'];

export function egressEnv(get: (name: string) => string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of EGRESS_ENV) {
    const value = get(name);
    if (value) env[name] = value;
  }
  return env;
}

/**
 * The private hosts a worker may reach: the project's API, where `sendMail`
 * posts back to, and the host's outbound proxy when it has one.
 */
function internalHosts(job: EdgeJob): string[] {
  const urls = [
    ...parseAllowedOrigins(Deno.env.get('EDGE_ALLOWED_INTERNAL_ORIGINS') ?? ''),
    ...(job.mail ? [job.mail.url] : []),
    ...Object.entries(egressEnv((name) => Deno.env.get(name)))
      .filter(([name]) => /^https?_proxy$/i.test(name))
      .map(([, value]) => value),
  ];
  return [...new Set(urls.filter((url) => URL.canParse(url)).map((url) => new URL(url).hostname.replace(/^\[|\]$/g, '')))];
}

/** How long a resolved internal host is reused, so a hot function costs no DNS query per call. */
const HOST_TTL_MS = 5_000;
const resolvedHosts = new Map<string, { addresses: string[]; expires: number }>();

/** A host that does not resolve contributes nothing: it stays denied. */
async function addressesOf(host: string): Promise<string[]> {
  const cached = resolvedHosts.get(host);
  if (cached && cached.expires > Date.now()) return cached.addresses;
  const addresses = (await resolveAddresses(host).catch(() => [])).sort();
  resolvedHosts.set(host, { addresses, expires: Date.now() + HOST_TTL_MS });
  return addresses;
}

export async function denyNetFor(job: EdgeJob): Promise<string> {
  return privateDenyList((await Promise.all(internalHosts(job).map(addressesOf))).flat()).join(',');
}

export interface PoolOptions {
  /** Hard cap on worker processes, warm and one-call ones together. */
  maxWorkers?: number;
  /** Calls that may wait for a process. Past it, a call is refused at once. */
  maxQueue?: number;
  /** How long a call waits for a process before it is refused. */
  queueTimeoutMs?: number;
  /** What all workers may hold together, in megabytes. Null: no shared limit. */
  memoryBudgetMb?: number | null;
  /** What the container's RAM-backed files hold, in megabytes: it comes out of the same budget. */
  ramFilesMb?: () => number;
  idleTtlMs?: number;
  maxInvocations?: number;
  runnerPath?: string;
}

/** What the pool is doing now, and what it had to refuse since it started. */
export interface PoolStats {
  maxWorkers: number;
  running: number;
  idle: number;
  queued: number;
  maxQueue: number;
  memoryMb: number;
  memoryBudgetMb: number | null;
  /** Calls refused because no process came free in time. */
  rejected: number;
  /** Calls killed because the workers together went over the memory budget. */
  overBudget: number;
}

interface Worker {
  key: string;
  process: Deno.ChildProcess;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  buffer: string;
  invocations: number;
  memoryLimitMb: number;
  /** The `--deny-net` it was started with. */
  denyNet: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  busy: boolean;
  workDir: string;
  /** Spawned for one call because the function's cached worker was busy. */
  ephemeral: boolean;
  /** Which memory limit the watchdog killed the process for. */
  overMemory: 'function' | 'pool' | null;
  /** Being stopped, and still holding its memory until it is reaped. */
  dying: boolean;
  /** Resident size at the last watchdog reading. */
  rssMb: number;
}

/** Kept out of the workers' budget: the sidecar itself, and a margin under the container's limit. */
const SIDECAR_RESERVE_MB = 128;
/** What a worker running an ordinary function weighs, measured at 60 to 90 MB. */
const TYPICAL_WORKER_MB = 96;
const MAX_DEFAULT_WORKERS = 16;

/** The container's memory limit in megabytes, or null when it has none (or outside Linux). */
function containerMemoryMb(): number | null {
  if (Deno.build.os !== 'linux') return null;
  for (const path of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const mb = Number(Deno.readTextFileSync(path).trim()) / 1024 / 1024; // "max" is NaN
      // cgroup v1 writes "no limit" as a number close to 2^63.
      if (mb > 0 && mb < 1024 * 1024) return mb;
    } catch {
      // Not this cgroup version.
    }
  }
  return null;
}

/** Pool size and shared memory for a container of `containerMb`. */
export function capacityFor(containerMb: number | null): { maxWorkers: number; memoryBudgetMb: number | null } {
  if (containerMb === null) return { maxWorkers: MAX_DEFAULT_WORKERS, memoryBudgetMb: null };
  const memoryBudgetMb = Math.max(TYPICAL_WORKER_MB, Math.floor(containerMb - SIDECAR_RESERVE_MB));
  const maxWorkers = Math.min(MAX_DEFAULT_WORKERS, Math.max(1, Math.floor(memoryBudgetMb / TYPICAL_WORKER_MB)));
  return { maxWorkers, memoryBudgetMb };
}

const CAPACITY = capacityFor(containerMemoryMb());

/**
 * /tmp is a tmpfs, so the modules Deno downloads there count against the
 * container's memory like the workers do.
 */
function containerRamFilesMb(): number {
  for (const path of ['/sys/fs/cgroup/memory.stat', '/sys/fs/cgroup/memory/memory.stat']) {
    try {
      return Number(/^shmem (\d+)/m.exec(Deno.readTextFileSync(path))?.[1] ?? 0) / 1024 / 1024;
    } catch {
      // Not this cgroup version.
    }
  }
  return 0;
}

/** A whole number from the environment, or the default. Compose forwards an unset variable as ''. */
export function wholeNumber(raw: string | undefined, min: number, fallback: number): number {
  const value = Number(raw || NaN);
  return Number.isInteger(value) && value >= min ? value : fallback;
}

const DEFAULTS = {
  maxWorkers: wholeNumber(Deno.env.get('EDGE_MAX_WORKERS'), 1, CAPACITY.maxWorkers),
  maxQueue: wholeNumber(Deno.env.get('EDGE_MAX_QUEUE'), 0, 64),
  // Capped: the API gives up on the sidecar 10 s after the function's own timeout.
  queueTimeoutMs: Math.min(wholeNumber(Deno.env.get('EDGE_QUEUE_TIMEOUT_MS'), 0, 5_000), 8_000),
  memoryBudgetMb: CAPACITY.memoryBudgetMb,
  // Outside a container the figure would be the whole machine's.
  ramFilesMb: CAPACITY.memoryBudgetMb === null ? () => 0 : containerRamFilesMb,
  idleTtlMs: Number(Deno.env.get('EDGE_WORKER_IDLE_TTL_MS') ?? 300_000),
  maxInvocations: Number(Deno.env.get('EDGE_WORKER_MAX_INVOCATIONS') ?? 500),
};

/**
 * --max-old-space-size caps the V8 heap only. ArrayBuffers live outside it, so
 * on Linux a function filling Uint8Arrays grew until the container itself was
 * killed. The watchdog caps the whole process instead: its resident size may
 * not pass the function's limit plus this allowance for Deno itself (an idle
 * worker is ~56 MB). A calibration knob, not a precise number.
 */
const BASE_RSS_MB = Number(Deno.env.get('EDGE_WORKER_BASE_RSS_MB') ?? 96);
const WATCHDOG_INTERVAL_MS = 50;

export class WorkerPool {
  /** Warm workers by function, least recently leased first. */
  private readonly workers = new Map<string, Worker>();
  /** Every process there is, one-call ones included. */
  private readonly live = new Set<Worker>();
  /** Processes started or being started, and not yet reaped. Never above maxWorkers. */
  private slots = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private readonly waiting: Array<() => void> = [];
  private closed = false;
  private rejected = 0;
  private overBudget = 0;
  private readonly options: Required<PoolOptions>;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();

  constructor(options: PoolOptions = {}) {
    // A watchdog that cannot read /proc enforces nothing, silently. Refuse to
    // start instead: Deno only allows /proc under --allow-all.
    if (Deno.build.os === 'linux') Deno.readTextFileSync('/proc/self/status');
    this.options = {
      maxWorkers: options.maxWorkers ?? DEFAULTS.maxWorkers,
      maxQueue: options.maxQueue ?? DEFAULTS.maxQueue,
      queueTimeoutMs: options.queueTimeoutMs ?? DEFAULTS.queueTimeoutMs,
      memoryBudgetMb: options.memoryBudgetMb === undefined ? DEFAULTS.memoryBudgetMb : options.memoryBudgetMb,
      ramFilesMb: options.ramFilesMb ?? DEFAULTS.ramFilesMb,
      idleTtlMs: options.idleTtlMs ?? DEFAULTS.idleTtlMs,
      maxInvocations: options.maxInvocations ?? DEFAULTS.maxInvocations,
      runnerPath: options.runnerPath ?? new URL('./runner.ts', import.meta.url).href,
    };
  }

  get size(): number {
    return this.workers.size;
  }

  stats(): PoolStats {
    const running = [...this.live].filter((worker) => worker.busy).length;
    return {
      maxWorkers: this.options.maxWorkers,
      running,
      idle: this.live.size - running,
      queued: this.waiting.length,
      maxQueue: this.options.maxQueue,
      memoryMb: Math.round(this.memoryMb()),
      memoryBudgetMb: this.options.memoryBudgetMb,
      rejected: this.rejected,
      overBudget: this.overBudget,
    };
  }

  /** @throws PoolSaturatedError when no process came free in time. The function did not run. */
  async run(job: EdgeJob): Promise<EdgeResult> {
    const key = await hash(JSON.stringify({ code: job.code, source: job.source }));
    const worker = await this.lease(key, job.limits.memoryLimitMb, await denyNetFor(job));
    const start = Date.now();

    try {
      await worker.writer.write(this.encoder.encode(JSON.stringify(job) + '\n'));
      const line = await this.readLine(worker, job.limits.timeoutMs);
      worker.invocations++;
      const result = JSON.parse(line) as EdgeResult;
      // A typed-array allocation past the cap throws a catchable RangeError
      // instead of taking the process down, so the runner reports it as an
      // ordinary function error. It is still the memory limit, so it still
      // has to be reported as one rather than as a raw V8 allocation failure.
      if (result.error && isOomMessage(result.error)) {
        return { ...result, error: memoryLimitMessage(job.limits.memoryLimitMb) };
      }
      return result;
    } catch (err) {
      // Any failure here means the worker is in an unknown state. Never reuse it.
      await this.retire(key, worker);
      return {
        value: undefined,
        stdout: '',
        error: await this.explain(err, job, worker),
        durationMs: Date.now() - start,
        ...(worker.overMemory === 'pool' ? { overCapacity: true as const } : {}),
      };
    } finally {
      worker.busy = false;
      if (worker.ephemeral) await this.kill(worker);
      else if (this.workers.get(key) === worker) {
        if (worker.invocations >= this.options.maxInvocations) await this.destroy(key);
        else {
          this.armIdleTimer(key, worker);
          this.waiting.shift()?.();
        }
      }
    }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.workers.clear();
    for (const wake of this.waiting.splice(0)) wake();
    await Promise.all([...this.live].map((worker) => this.kill(worker)));
  }

  /**
   * A process for one call: the function's warm one when it is free, else a new
   * one, else the first to come free. The checks and the slot count run without
   * an await between them, so two calls cannot both take the last slot.
   */
  private async lease(key: string, memoryLimitMb: number, denyNet: string): Promise<Worker> {
    const deadline = Date.now() + this.options.queueTimeoutMs;
    let queued = false;
    for (;;) {
      if (this.closed) throw new PoolSaturatedError(this.options.maxWorkers);
      const warm = this.workers.get(key);
      if (warm && !warm.busy) {
        // Both flags are baked into the process, so a changed memory limit, or an
        // API container that came back on another address, needs a new one.
        if (warm.memoryLimitMb === memoryLimitMb && warm.denyNet === denyNet) return this.reuse(key, warm);
        await this.takeSlotOf(key, warm);
        return await this.start(key, memoryLimitMb, denyNet);
      }

      if (this.slots < this.options.maxWorkers) {
        this.slots++;
        return await this.start(key, memoryLimitMb, denyNet);
      }

      // Map order is recency order (see reuse), so this is the least recently used.
      const idle = [...this.workers].find(([, worker]) => !worker.busy);
      if (idle) {
        await this.takeSlotOf(...idle);
        return await this.start(key, memoryLimitMb, denyNet);
      }

      if (Date.now() >= deadline || (!queued && this.waiting.length >= this.options.maxQueue)) {
        this.rejected++;
        throw new PoolSaturatedError(this.options.maxWorkers);
      }
      // A call that was woken and found nothing left keeps its place at the front.
      await this.waitForRelease(deadline - Date.now(), queued);
      queued = true;
    }
  }

  /**
   * Stop an idle worker and keep its slot. Releasing it would wake the next call
   * in the queue, which would take the slot ahead of the one that made room.
   */
  private async takeSlotOf(key: string, worker: Worker): Promise<void> {
    this.workers.delete(key);
    await this.kill(worker, { keepSlot: true });
  }

  private reuse(key: string, worker: Worker): Worker {
    if (worker.idleTimer !== null) clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
    worker.busy = true;
    // Re-insert so the Map's iteration order is recency order, which is what
    // makes eviction least-recently-used rather than first-created. Without
    // this a hot function is evicted ahead of a cold one purely because it was
    // leased first.
    this.workers.delete(key);
    this.workers.set(key, worker);
    return worker;
  }

  /** Start a process in a slot already counted, and give the slot back if it cannot start. */
  private async start(key: string, memoryLimitMb: number, denyNet: string): Promise<Worker> {
    try {
      if (this.closed) throw new PoolSaturatedError(this.options.maxWorkers);
      const worker = await this.spawn(key, memoryLimitMb, denyNet);
      // A concurrent call of a function already running gets a process of its
      // own for that one call. Killing the busy worker to make room would fail
      // the call in flight: a burst of webhooks on one function must not.
      if (this.workers.has(key)) worker.ephemeral = true;
      else this.workers.set(key, worker);
      return worker;
    } catch (err) {
      this.releaseSlot();
      throw err;
    }
  }

  private waitForRelease(timeoutMs: number, atFront: boolean): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const index = this.waiting.indexOf(wake);
        if (index >= 0) this.waiting.splice(index, 1);
        resolve();
      }, timeoutMs);
      if (atFront) this.waiting.unshift(wake);
      else this.waiting.push(wake);
    });
  }

  private releaseSlot(): void {
    this.slots--;
    this.waiting.shift()?.();
  }

  private memoryMb(): number {
    return [...this.live].reduce((total, worker) => total + worker.rssMb, this.options.ramFilesMb());
  }

  private async spawn(key: string, memoryLimitMb: number, denyNet: string): Promise<Worker> {
    const workDir = await Deno.makeTempDir({ prefix: 'edge-worker-' });
    const command = new Deno.Command(Deno.execPath(), {
      args: [
        'run',
        '--allow-net',
        `--deny-net=${denyNet}`,
        '--no-prompt',
        // Operator code must not resolve through, or write into, the sidecar's
        // own deno.json and deno.lock: one function's dependency graph would
        // pin another's, and the image's filesystem is read-only anyway.
        '--no-config',
        '--no-lock',
        // Scoped to exactly this one variable, not a blanket --allow-env: the
        // child can read the origin allowlist it needs to enforce the fetch
        // guard, and nothing else of the host environment.
        '--allow-env=EDGE_ALLOWED_INTERNAL_ORIGINS,EDGE_WORKER_DIR',
        `--allow-read=${workDir}`,
        `--allow-write=${workDir}`,
        `--v8-flags=--max-old-space-size=${memoryLimitMb}`,
        this.options.runnerPath,
      ],
      env: {
        DENO_DIR: Deno.env.get('DENO_DIR') ?? '/tmp/deno-dir',
        EDGE_ALLOWED_INTERNAL_ORIGINS: Deno.env.get('EDGE_ALLOWED_INTERNAL_ORIGINS') ?? '',
        EDGE_WORKER_DIR: workDir,
        ...egressEnv(name => Deno.env.get(name)),
        // Windows cannot open a socket without it (os error 10106). Unset on
        // Linux, where the sidecar actually runs.
        ...(Deno.build.os === 'windows' ? { SYSTEMROOT: Deno.env.get('SYSTEMROOT') ?? 'C:\\Windows' } : {}),
      },
      clearEnv: true,
      stdin: 'piped',
      stdout: 'piped',
      stderr: 'piped',
    });

    const process = command.spawn();
    const worker: Worker = {
      key,
      process,
      writer: process.stdin.getWriter(),
      reader: process.stdout.getReader(),
      buffer: '',
      invocations: 0,
      memoryLimitMb,
      denyNet,
      idleTimer: null,
      busy: true,
      workDir,
      ephemeral: false,
      overMemory: null,
      dying: false,
      rssMb: 0,
    };
    this.live.add(worker);
    if (Deno.build.os === 'linux' && this.watchdog === null) {
      this.watchdog = setInterval(() => this.checkMemory(), WATCHDOG_INTERVAL_MS);
    }
    return worker;
  }

  /** Read one newline-delimited JSON line, or kill the process at the budget. */
  private async readLine(worker: Worker, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const newline = worker.buffer.indexOf('\n');
      if (newline >= 0) {
        const line = worker.buffer.slice(0, newline);
        worker.buffer = worker.buffer.slice(newline + 1);
        return line;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new TimeoutError(timeoutMs);

      const read = worker.reader.read();
      const timer = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), remaining));
      const outcome = await Promise.race([read, timer]);
      if (outcome === 'timeout') throw new TimeoutError(timeoutMs);
      if (outcome.done) throw new WorkerExitError();
      worker.buffer += this.decoder.decode(outcome.value, { stream: true });
    }
  }

  /**
   * Turn a worker failure into the sentence that explains it. A process that
   * died is the same event whether it ran out of memory or crashed, so the
   * memory limit is only claimed when V8 said so on stderr.
   */
  private async explain(err: unknown, job: EdgeJob, worker: Worker): Promise<string> {
    if (err instanceof TimeoutError) {
      return `Function timed out after ${job.limits.timeoutMs}ms.`;
    }
    if (err instanceof WorkerExitError && worker.overMemory === 'pool') {
      return `Function stopped: the functions running together used more than the ${this.options.memoryBudgetMb} MB this project's edge runtime has. Retry, or give the runtime more memory.`;
    }
    if (err instanceof WorkerExitError && worker.overMemory) {
      return memoryLimitMessage(job.limits.memoryLimitMb);
    }
    if (err instanceof WorkerExitError) {
      const stderr = await readAll(worker.process.stderr).catch(() => '');
      if (isOomMessage(stderr)) {
        return memoryLimitMessage(job.limits.memoryLimitMb);
      }
      return `The function's worker process exited unexpectedly. ${stderr.trim().slice(0, 500)}`.trim();
    }
    return err instanceof Error ? err.message : String(err);
  }

  private armIdleTimer(key: string, worker: Worker): void {
    if (worker.idleTimer !== null) clearTimeout(worker.idleTimer);
    worker.idleTimer = setTimeout(() => void this.destroy(key), this.options.idleTtlMs);
  }

  /** Drop this worker, from the cache too if it is the one cached for `key`. */
  private async retire(key: string, worker: Worker): Promise<void> {
    if (this.workers.get(key) === worker) await this.destroy(key);
    else await this.kill(worker);
  }

  private async destroy(key: string): Promise<void> {
    const worker = this.workers.get(key);
    if (!worker) return;
    this.workers.delete(key);
    await this.kill(worker);
  }

  private async kill(worker: Worker, { keepSlot = false } = {}): Promise<void> {
    worker.dying = true;
    if (worker.idleTimer !== null) clearTimeout(worker.idleTimer);
    try {
      worker.process.kill('SIGKILL');
    } catch {
      // Already gone.
    }
    await worker.writer.close().catch(() => {});
    await worker.reader.cancel().catch(() => {});
    await worker.process.status.catch(() => {});
    await Deno.remove(worker.workDir, { recursive: true }).catch(() => {});
    // Only now is its memory back. `delete` is true once, however many callers killed it.
    if (!this.live.delete(worker)) return;
    if (!this.live.size && this.watchdog !== null) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    if (!keepSlot) this.releaseSlot();
  }

  /** A warm worker can retain or allocate memory between calls. Sample the whole
   * pool together before deciding whether a running function needs to stop. */
  private checkMemory(): void {
    for (const worker of this.live) {
      worker.rssMb = residentMb(worker.process.pid);
      if (worker.dying || worker.rssMb <= worker.memoryLimitMb + BASE_RSS_MB) continue;
      if (worker.busy) terminate(worker, 'function');
      else void this.destroy(worker.key);
    }
    const budget = this.options.memoryBudgetMb;
    if (budget === null || this.memoryMb() <= budget) return;
    // One at a time: its memory is only back once it has exited.
    if ([...this.live].some(worker => worker.dying)) return;
    const idle = [...this.workers].find(([, worker]) => !worker.busy);
    if (idle) return void this.destroy(idle[0]);
    const largest = [...this.live].reduce((a, b) => (b.rssMb > a.rssMb ? b : a));
    this.overBudget++;
    terminate(largest, 'pool');
  }
}

/** Every process was busy for longer than a call may wait, or too many calls were waiting already. */
export class PoolSaturatedError extends Error {
  constructor(maxWorkers: number) {
    super(`The edge runtime is at capacity (${maxWorkers} functions running). Retry in a moment.`);
  }
}

class TimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`timed out after ${timeoutMs}ms`);
  }
}

class WorkerExitError extends Error {
  constructor() {
    super('worker exited');
  }
}

function residentMb(pid: number): number {
  try {
    return Number(/^VmRSS:\s+(\d+)/m.exec(Deno.readTextFileSync(`/proc/${pid}/status`))?.[1] ?? 0) / 1024;
  } catch (err) {
    // NotFound: the process is already gone. Anything else is unexpected, since
    // the constructor checked /proc is readable; never crash the sidecar over it
    // from inside a timer.
    if (!(err instanceof Deno.errors.NotFound)) console.error('memory watchdog:', err);
    return 0;
  }
}

function terminate(worker: Worker, reason: 'function' | 'pool'): void {
  worker.overMemory = reason;
  worker.dying = true;
  try {
    worker.process.kill('SIGKILL');
  } catch {
    // Already gone.
  }
}

function isOomMessage(text: string): boolean {
  return /heap out of memory|Allocation failed|JavaScript heap|Array buffer allocation failed|Invalid (typed )?array (buffer )?length/i
    .test(
      text,
    );
}

function memoryLimitMessage(memoryLimitMb: number): string {
  return `Function exceeded its ${memoryLimitMb} MB memory limit. Raise it on the function, or reduce what it holds in memory.`;
}

async function hash(code: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(merged);
}
