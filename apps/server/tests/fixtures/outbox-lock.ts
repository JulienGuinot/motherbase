import { Client } from 'pg';

/**
 * Test files run side by side on one database, and a worker claims any event of
 * the outbox, another file's included. A file that drains it holds this lock.
 */
export async function lockOutbox(): Promise<() => Promise<void>> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(`SELECT pg_advisory_lock(hashtext('motherbase-tests-outbox'))`);
  return () => client.end();
}
