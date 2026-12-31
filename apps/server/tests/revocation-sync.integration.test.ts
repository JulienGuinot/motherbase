import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAccessTokensForTests, accessTokenAccepted, revokeAccessTokens } from '../auth/access-tokens';
import { startRevocationSync } from '../auth/revocation-sync';
import { PgListener } from '../lib/pg-listener';

// Postgres-gated. The other API process is played by a plain connection.
const CHANNEL = 'access_token_revocations';
const url = process.env.DATABASE_URL!;
const prisma = new PrismaClient();
let other: Client;
let stop: () => Promise<void>;
let heard: string[];

const later = () => Date.now() + 60_000;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const announce = (payload: string) => other.query('SELECT pg_notify($1, $2)', [CHANNEL, payload]);
const listeners = async () =>
  (await other.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND query = $1 AND pid <> pg_backend_pid()`,
    [`LISTEN ${CHANNEL}`]
  )).rows;

beforeEach(async () => {
  __resetAccessTokensForTests();
  other = new Client({ connectionString: url });
  await other.connect();
  heard = [];
  other.on('notification', ({ payload }) => heard.push(payload!));
  stop = startRevocationSync(prisma, new PgListener(url));
  // Connecting refuses what was minted before: that is the sign it is listening.
  await vi.waitFor(() => expect(accessTokenAccepted('anyone', 1)).toBe(false), { timeout: 5_000 });
  __resetAccessTokensForTests();
});

afterEach(async () => {
  await stop();
  await other.end();
});
afterAll(() => prisma.$disconnect());

describe('revocations between two processes', () => {
  it('applies one made elsewhere, to that user only', async () => {
    const minted = Date.now() - 1;
    await announce(JSON.stringify({ from: 'other', revocation: { kind: 'tokens', userId: 'ada' } }));
    await vi.waitFor(() => expect(accessTokenAccepted('ada', minted)).toBe(false));
    expect(accessTokenAccepted('ada', later())).toBe(true);
    expect(accessTokenAccepted('grace', minted)).toBe(true);
  });

  it('refuses everyone on a message it cannot read', async () => {
    await announce('{"from":"other"');
    await vi.waitFor(() => expect(accessTokenAccepted('grace', 1)).toBe(false));
  });

  it('announces its own, and does not apply it again when it comes back', async () => {
    await other.query(`LISTEN ${CHANNEL}`);
    revokeAccessTokens('ada', 1_000);
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    expect(JSON.parse(heard[0]).revocation).toEqual({ kind: 'tokens', userId: 'ada' });
    await wait(100);
    // Signed in again right after: applied twice, the cutoff would be now.
    expect(accessTokenAccepted('ada', 1_001)).toBe(true);
  });

  it('refuses every earlier token after losing the connection', async () => {
    const [{ pid }] = await listeners();
    await other.query('SELECT pg_terminate_backend($1)', [pid]);
    await vi.waitFor(() => expect(accessTokenAccepted('grace', 1)).toBe(false), { timeout: 8_000, interval: 100 });
  }, 10_000);

  it('closes its connection when the last subscriber leaves', async () => {
    await stop();
    await vi.waitFor(async () => expect(await listeners()).toEqual([]));
  });
});
