/** Default memory cap, in megabytes, when a function declares none. */
const DEFAULT_MEMORY_LIMIT_MB = 128;
/** Default wall-clock execution budget, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Ceilings an operator-configured limit cannot exceed. A function's own limits
 * are a request, not an authority: one badly configured function must not
 * decide how much of the host it gets.
 */
export const MAX_MEMORY_LIMIT_MB = Number(process.env.EDGE_MAX_MEMORY_MB ?? 512);
export const MAX_TIMEOUT_MS = Number(process.env.EDGE_MAX_TIMEOUT_MS ?? 60_000);

export interface EdgeLimits {
  memoryLimitMb: number;
  timeoutMs: number;
}

/** The HTTP request a module-shaped function is handed. */
export interface EdgeRequestInit {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: string;
}

/**
 * Who invoked the function, as the API verified it: the same identity and
 * Postgres role a REST request with these headers would get. A function reads
 * it from its handler's second argument (`(req, { caller })`) instead of
 * re-verifying the forwarded `Authorization` header. `user` is null for anon
 * and for a secret key used alone; a scheduled or Studio run has no caller.
 */
export interface EdgeCaller {
  role: 'anon' | 'authenticated' | 'service_role';
  user: { id: string; email: string | null; role: string | null; isAnonymous: boolean } | null;
}

/** Where the sidecar posts a function's `sendMail()` calls. One invocation only. */
export interface EdgeMailBridge {
  url: string;
  token: string;
}

export interface SandboxResult {
  value: unknown;
  stdout: string;
  error: string | null;
  durationMs: number;
  /** The runtime had no process free and refused the call: the function did not run. */
  saturated?: true;
  /** Stopped part-way because the functions together were out of memory. It may have had effects. */
  overCapacity?: true;
  /**
   * Present when the function used the `(req: Request) => Response` shape. The
   * caller sends it verbatim: a webhook handler that answers 400 has to reach
   * the sender as a 400, not as a 200 wrapping a description of one.
   */
  response?: { status: number; headers: Record<string, string>; body: string };
}

/** What the sidecar's worker pool is doing (`PoolStats` in deploy/edge-runtime/pool.ts). */
export interface EdgeRuntimeStats {
  maxWorkers: number;
  running: number;
  idle: number;
  queued: number;
  maxQueue: number;
  memoryMb: number;
  memoryBudgetMb: number | null;
  rejected: number;
  overBudget: number;
}

/** Clamp a requested pair of limits into the configured ceilings. */
export function resolveLimits(requested: Partial<EdgeLimits> = {}): EdgeLimits {
  const memory = Number(requested.memoryLimitMb) || DEFAULT_MEMORY_LIMIT_MB;
  const timeout = Number(requested.timeoutMs) || DEFAULT_TIMEOUT_MS;
  return {
    memoryLimitMb: Math.min(Math.max(Math.floor(memory), 8), MAX_MEMORY_LIMIT_MB),
    timeoutMs: Math.min(Math.max(Math.floor(timeout), 100), MAX_TIMEOUT_MS),
  };
}
