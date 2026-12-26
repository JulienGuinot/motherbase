import { createReadStream, createWriteStream } from 'fs';
import { rename } from 'fs/promises';
import { createInterface } from 'readline';
import { pipeline } from 'stream/promises';

/**
 * Restoring over a database that already holds data.
 *
 * A dump only creates: loaded over the project it was taken from, it stops at
 * the first object that is still there (`schema "auth" already exists`). So a
 * restore first empties the database, in the same transaction as the load: if
 * any line of the dump fails, the data that was there is still there.
 *
 * `pg_dump --clean` is not the answer. It only drops what existed when the dump
 * was taken, so a table created since then that references an older one makes
 * the drop fail, and it does nothing for dumps already sitting on disk.
 */
export const RESET_DATABASE_SQL = `
-- A stuck client must fail the restore, not hang it. The dump's own preamble
-- lifts this again, once every lock is already held.
SET LOCAL lock_timeout = '30s';
SET LOCAL client_min_messages = warning;

DO $reset$
DECLARE
  item record;
BEGIN
  FOR item IN SELECT evtname FROM pg_event_trigger e
    WHERE NOT EXISTS (SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_event_trigger'::regclass AND d.objid = e.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('DROP EVENT TRIGGER %I', item.evtname);
  END LOOP;

  FOR item IN SELECT pubname FROM pg_publication LOOP
    EXECUTE format('DROP PUBLICATION %I', item.pubname);
  END LOOP;

  -- Extensions go too: pg_cron keeps its jobs in a table the dump refills, so
  -- leaving it installed would restore every job on top of itself.
  FOR item IN SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' LOOP
    EXECUTE format('DROP EXTENSION IF EXISTS %I CASCADE', item.extname);
  END LOOP;

  FOR item IN SELECT nspname FROM pg_namespace
    WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'
  LOOP
    EXECUTE format('DROP SCHEMA %I CASCADE', item.nspname);
  END LOOP;

  PERFORM lo_unlink(oid) FROM pg_largeobject_metadata;
END
$reset$;

-- As initdb creates it: pg_dump writes only what differs from this.
CREATE SCHEMA public AUTHORIZATION pg_database_owner;
COMMENT ON SCHEMA public IS 'standard public schema';
GRANT USAGE ON SCHEMA public TO PUBLIC;
`;

const PROJECT_MARKER = /^CREATE TABLE (?:IF NOT EXISTS )?public\._prisma_migrations\b/;
const LARGE_OBJECTS_MARKER = /^-- Data for Name: BLOBS; Type: BLOBS;/;

export interface DumpContents {
  /**
   * The file holds a whole project, and may therefore replace one.
   *
   * Emptying the database is only right when the file refills it. A `.sql` that
   * was uploaded with two tables in it must not cost every other table, so
   * anything without the platform's own migration table is loaded on top.
   */
  project: boolean;
  largeObjects: boolean;
}

/** latin1 maps every byte to one character, so lines survive the round trip whatever they hold. */
export async function* dumpLines(file: string): AsyncGenerator<string> {
  const input = createReadStream(file, 'latin1');
  try {
    yield* createInterface({ input });
  } finally {
    input.destroy();
  }
}

export async function inspectDump(file: string): Promise<DumpContents> {
  const contents: DumpContents = { project: false, largeObjects: false };
  for await (const line of dumpLines(file)) {
    if (PROJECT_MARKER.test(line)) contents.project = true;
    if (LARGE_OBJECTS_MARKER.test(line)) contents.largeObjects = true;
    if (contents.project && contents.largeObjects) break;
  }
  return contents;
}

/**
 * Drop the BEGIN and COMMIT pg_dump puts around large objects.
 *
 * Inside the restore's own transaction that COMMIT ends it halfway: the reset
 * and the tables are final while constraints, indexes and policies are still to
 * come, and a failure there can no longer be undone.
 */
export async function* withoutInnerTransactions(lines: AsyncIterable<string>): AsyncGenerator<string> {
  let inLargeObjects = false;
  for await (const line of lines) {
    if (LARGE_OBJECTS_MARKER.test(line)) inLargeObjects = true;
    if (inLargeObjects && line === 'BEGIN;') continue;
    if (inLargeObjects && line === 'COMMIT;') {
      inLargeObjects = false;
      continue;
    }
    yield line;
  }
}

export async function removeInnerTransactions(file: string): Promise<void> {
  const rewritten = `${file}.single`;
  async function* output(): AsyncGenerator<Buffer> {
    for await (const line of withoutInnerTransactions(dumpLines(file))) yield Buffer.from(`${line}\n`, 'latin1');
  }
  await pipeline(output, createWriteStream(rewritten));
  await rename(rewritten, file);
}
