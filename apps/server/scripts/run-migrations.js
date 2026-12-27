const { spawnSync } = require('child_process');
const { Client } = require('pg');

// The original version of this migration used CREATE INDEX CONCURRENTLY, which
// Prisma cannot run inside its migration transaction. Deployments that pulled
// that image keep a failed row in _prisma_migrations and Prisma refuses every
// subsequent startup until it is explicitly marked rolled back.
const RECOVERABLE_FAILED_MIGRATIONS = ['20260720030000_data_retention'];
const PRISMA_ARGS = ['--no-install', 'prisma'];
const SCHEMA_ARGS = ['--schema', 'apps/server/prisma/schema.prisma'];

function runPrisma(args) {
  const result = spawnSync('npx', [...PRISMA_ARGS, ...args, ...SCHEMA_ARGS], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function runPrismaOrExit(args) {
  const status = runPrisma(args);
  if (status !== 0) process.exit(status);
}

/** Migrations Prisma recorded as started and never finished; only those of `names` when given. */
async function findFailures(
  databaseUrl,
  names = null,
  createClient = connectionString => new Client({ connectionString })
) {
  const client = createClient(databaseUrl);
  await client.connect();
  try {
    const result = await client.query(
      `SELECT migration_name
         FROM "_prisma_migrations"
        WHERE ($1::text[] IS NULL OR migration_name = ANY($1::text[]))
          AND finished_at IS NULL
          AND rolled_back_at IS NULL`,
      [names]
    );
    return result.rows.map(row => row.migration_name);
  } catch (error) {
    // A brand-new database has no Prisma history yet; migrate deploy creates it.
    if (error?.code === '42P01') return [];
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  for (const migration of await findFailures(databaseUrl, RECOVERABLE_FAILED_MIGRATIONS)) {
    console.warn(`[migrations] recovering previously failed migration ${migration}`);
    runPrismaOrExit(['migrate', 'resolve', '--rolled-back', migration]);
  }

  // Only a failure of this run is forgiven below. One that was already there
  // makes Prisma refuse to start, and stays for an operator to look at.
  const before = new Set(await findFailures(databaseUrl));
  const status = runPrisma(['migrate', 'deploy']);
  if (status === 0) return;

  // PostgreSQL ran the migration in one implicit transaction, so failing left
  // nothing of it behind except this record, which would stop every release
  // from starting, the previous one included. Clearing it is what lets the
  // Console put a project back on the release it came from.
  for (const migration of (await findFailures(databaseUrl)).filter(name => !before.has(name))) {
    console.warn(`[migrations] ${migration} failed and was undone`);
    runPrisma(['migrate', 'resolve', '--rolled-back', migration]);
  }
  process.exit(status);
}

if (require.main === module) {
  main().catch(error => {
    console.error('[migrations] failed:', error?.message ?? error);
    process.exit(1);
  });
}

module.exports = { RECOVERABLE_FAILED_MIGRATIONS, findFailures };
