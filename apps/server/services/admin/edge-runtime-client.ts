import { Readable } from 'stream';
import { createInterface } from 'readline';
import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';
import {
  resolveLimits,
  type EdgeLimits,
  type EdgeMailBridge,
  type EdgeRequestInit,
  type EdgeResponseSink,
  type SandboxResult,
} from './edge-runtime-contract';

const TOKEN_HEADER = 'x-edge-runtime-token';

export interface EdgeRuntimeRunOptions {
  limits?: Partial<EdgeLimits>;
  request?: EdgeRequestInit;
  mail?: EdgeMailBridge;
  /** Load the module without calling its handler. */
  check?: boolean;
  /** Takes the function's response as it is produced. */
  sink?: EdgeResponseSink;
}

export interface EdgeRuntimeClientOptions {
  baseUrl?: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Executes edge code through the private Deno sidecar (deploy/edge-runtime).
 * Never throws for a failed run: an unreachable sidecar is reported on the
 * result like any other function error, so it lands in the invocation log.
 */
export class EdgeRuntimeClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: EdgeRuntimeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? env.EDGE_RUNTIME_URL).replace(/\/+$/, '');
    this.token = options.token ?? env.EDGE_RUNTIME_TOKEN;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async run(
    code: string,
    context: Record<string, unknown>,
    secrets: Record<string, string> = {},
    options: EdgeRuntimeRunOptions = {}
  ): Promise<SandboxResult> {
    const startedAt = Date.now();
    const limits = resolveLimits(options.limits);
    const { sink } = options;
    const request = options.request ?? { method: 'POST', body: JSON.stringify(context ?? {}) };

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/invoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: this.token },
        body: JSON.stringify({
          code, context, env: secrets, request, limits, mail: options.mail, check: options.check, stream: sink ? true : undefined,
        }),
        // The sidecar kills a worker at its timeout; this only covers a sidecar
        // that stopped answering altogether.
        signal: AbortSignal.any([AbortSignal.timeout(limits.timeoutMs + 10_000), ...(sink ? [sink.signal] : [])]),
      });
      const streaming = sink && response.headers.get('content-type') === 'application/x-ndjson';
      const payload: unknown = streaming ? await relay(response, sink) : await response.json().catch(() => null);

      if (!response.ok) {
        return errorResult(
          getErrorMessage(payload) ?? `The edge runtime answered HTTP ${response.status}. Retry the request.`,
          startedAt
        );
      }
      if (!isSandboxResult(payload)) {
        return errorResult(
          'The edge runtime returned an invalid response. Restart the edge-runtime service and retry.',
          startedAt
        );
      }
      return payload;
    } catch {
      if (sink?.signal.aborted) return errorResult('The client closed the connection before the response ended.', startedAt);
      return errorResult(
        env.EDGE_RUNTIME_REPLICAS === '0'
          ? 'Edge functions are turned off for this project. Turn them on in the Console (Project Settings > General > Services) and retry.'
          : `The edge runtime is not reachable at ${this.baseUrl}. Start the edge-runtime service and retry.`,
        startedAt
      );
    }
  }

  /**
   * Deploy-time gate: load the module (resolving every import) without calling
   * its handler, so a missing package or a syntax error is a 400 on save
   * rather than a 500 on the first invocation.
   */
  async check(code: string): Promise<void> {
    const result = await this.run(code, {}, {}, { limits: { timeoutMs: 15_000 }, check: true });
    if (result.error) throw new HttpException(`Edge function cannot be deployed: ${result.error}`, 400);
  }
}

/** Hand the response to `sink` frame by frame. Returns the result line that ends it. */
async function relay(response: Response, sink: EdgeResponseSink): Promise<unknown> {
  if (!response.body) return null;
  const lines = createInterface({ input: Readable.fromWeb(response.body as any), crlfDelay: Infinity });
  for await (const line of lines) {
    const message = JSON.parse(line) as { head?: { status: number; headers: [string, string][] }; chunk?: string };
    if (message.head) sink.head(message.head.status, message.head.headers);
    else if (message.chunk !== undefined) await sink.write(Buffer.from(message.chunk, 'base64'));
    else return message;
  }
  return null;
}

function errorResult(error: string, startedAt: number): SandboxResult {
  return { value: undefined, stdout: '', error, durationMs: Date.now() - startedAt };
}

function getErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  return typeof payload.error === 'string' ? payload.error : null;
}

function isSandboxResult(payload: unknown): payload is SandboxResult {
  if (!payload || typeof payload !== 'object') return false;
  const result = payload as Partial<SandboxResult>;
  return (
    typeof result.stdout === 'string' &&
    (typeof result.error === 'string' || result.error === null) &&
    typeof result.durationMs === 'number'
  );
}
