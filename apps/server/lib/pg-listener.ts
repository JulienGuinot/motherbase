import { Client } from 'pg';
import { env } from '../config/env';
import { logActivity } from './activity-log';
import { errorMessage } from './errors';

/** How long to wait before rebuilding the connection after it drops. */
const RETRY_MS = 2_000;
// A connection whose other end vanished reports no error by itself, and
// subscribers trust it to announce events. So ask it something now and then.
const CHECK_MS = 30_000;
const CHECK_TIMEOUT_MS = 5_000;

export interface PgSubscriber {
  onNotify(payload: string): void;
  /** Listening, for the first time or again: what was sent before this was missed. */
  onUp?(): void;
  onDown?(): void;
}

/**
 * One dedicated connection that LISTENs for the whole process, open while
 * anything subscribes. A pooled connection cannot do it: LISTEN belongs to the
 * session that issued it.
 */
export class PgListener {
  private readonly subscribers = new Map<string, PgSubscriber>();
  private client: Client | null = null;
  private listening = false;
  private check: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly url: string) {}

  /** One subscriber per channel. Returns how to leave; the last one out closes the connection. */
  subscribe(channel: string, subscriber: PgSubscriber): () => Promise<void> {
    if (this.subscribers.has(channel)) throw new Error(`Already listening on ${channel}`);
    this.subscribers.set(channel, subscriber);
    if (this.listening) {
      const client = this.client!;
      client.query(`LISTEN ${channel}`).then(
        () => this.client === client && this.subscribers.get(channel) === subscriber && subscriber.onUp?.(),
        error => this.fail(client, error)
      );
    } else if (!this.client && !this.retry) {
      this.connect();
    }
    return async () => {
      if (this.subscribers.get(channel) !== subscriber) return;
      this.subscribers.delete(channel);
      if (!this.subscribers.size) await this.close();
      else if (this.listening) await this.client!.query(`UNLISTEN ${channel}`).catch(() => undefined);
    };
  }

  private connect(): void {
    const client = new Client({ connectionString: this.url, keepAlive: true, query_timeout: CHECK_TIMEOUT_MS });
    this.client = client;
    client.on('notification', ({ channel, payload }) => this.subscribers.get(channel)?.onNotify(payload ?? ''));
    client.on('error', error => this.fail(client, error));
    void this.listen(client).catch(error => this.fail(client, error));
  }

  private async listen(client: Client): Promise<void> {
    await client.connect();
    const announced = new Map<string, PgSubscriber>();
    // Someone may subscribe while a LISTEN is in flight, so look again until none is left.
    for (;;) {
      const next = [...this.subscribers].find(([channel, subscriber]) => announced.get(channel) !== subscriber);
      if (!next) break;
      await client.query(`LISTEN ${next[0]}`);
      announced.set(...next);
    }
    if (this.client !== client) return; // closed meanwhile
    this.listening = true;
    this.check = setInterval(() => void client.query('SELECT 1').catch(error => this.fail(client, error)), CHECK_MS);
    this.check.unref();
    for (const subscriber of this.subscribers.values()) subscriber.onUp?.();
  }

  private fail(client: Client, error: unknown): void {
    if (this.client !== client) return; // already replaced or closed
    logActivity('error', 'realtime', `LISTEN connection lost: ${errorMessage(error)}`);
    const wasListening = this.listening;
    void this.release();
    if (wasListening) for (const subscriber of this.subscribers.values()) subscriber.onDown?.();
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, RETRY_MS);
    this.retry.unref();
  }

  private async close(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    await this.release();
  }

  private async release(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.listening = false;
    if (this.check) clearInterval(this.check);
    this.check = null;
    if (!client) return;
    client.removeAllListeners();
    client.on('error', () => undefined); // a dying socket may still report one
    await client.end().catch(() => undefined);
  }
}

/** The process-wide one. */
export const pgListener = new PgListener(env.DATABASE_URL);
