import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { logActivity } from '../lib/activity-log';
import { describeError } from '../lib/errors';
import { pgListener, type PgListener } from '../lib/pg-listener';
import { applyRevocation, publishRevocationsWith, type Revocation } from './access-tokens';

// Revocations are remembered in memory (auth/access-tokens.ts), so a second
// process on the same database, such as the old container during an update,
// would keep honouring a token this one refuses. Each is announced with NOTIFY.

/** Waits before announcing again what the database could not take. */
const RETRY_MS = [1_000, 5_000, 30_000];
const CHANNEL = 'access_token_revocations';
const messageSchema = z.object({
  from: z.string(),
  revocation: z.union([
    z.object({ kind: z.literal('tokens'), userId: z.string().nullable() }),
    z.object({ kind: z.literal('keys') }),
  ]),
});

/** Share revocations with the other processes on this database. Returns how to stop. */
export function startRevocationSync(prisma: PrismaClient, listener: PgListener = pgListener): () => Promise<void> {
  // Our own announcements come back to us. Applied a second time, they would
  // refuse the token of someone who signed in again meanwhile.
  const from = randomUUID();
  publishRevocationsWith(revocation => {
    const message = JSON.stringify({ from, revocation });
    const announce = (attempt = 0): void => {
      prisma.$executeRaw`SELECT pg_notify(${CHANNEL}, ${message})`.catch((error: unknown) => {
        logActivity('error', 'auth', `could not announce a revocation to other processes: ${describeError(error)}`);
        if (attempt < RETRY_MS.length) setTimeout(() => announce(attempt + 1), RETRY_MS[attempt]).unref();
      });
    };
    announce();
  });
  const unsubscribe = listener.subscribe(CHANNEL, {
    onNotify: payload => {
      const message = parse(payload);
      if (message?.from !== from) applyRevocation(message?.revocation ?? { kind: 'tokens', userId: null });
    },
    // Announcements made while nobody listened are lost: refuse every token
    // minted so far instead. It costs each client one refresh.
    onUp: () => {
      applyRevocation({ kind: 'keys' });
      applyRevocation({ kind: 'tokens', userId: null });
    },
  });
  return async () => {
    publishRevocationsWith(null);
    await unsubscribe();
  };
}

/** Null when unreadable, which the caller treats as "anyone may have been revoked". */
function parse(payload: string): { from: string; revocation: Revocation } | null {
  try {
    return messageSchema.parse(JSON.parse(payload));
  } catch {
    return null;
  }
}
