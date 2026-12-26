import { existsSync } from 'fs';
import path from 'path';
import { env } from '../../config/env';
import { runCommand } from './pg-command';

/** The server runs from its workspace in development and from the repo root in the image. */
function schemaPath(): string {
  const candidates = ['prisma/schema.prisma', 'apps/server/prisma/schema.prisma'].map(p => path.resolve(process.cwd(), p));
  return candidates.find(existsSync) ?? candidates[0];
}

/**
 * Bring the platform tables up to this server's version, as every boot does.
 *
 * A dump carries the schema of the version that took it. Restored under a newer
 * server without this, the API queries columns that do not exist until someone
 * thinks to restart it.
 */
export async function applyPlatformMigrations(): Promise<void> {
  const cli = require.resolve('prisma/build/index.js');
  await runCommand(process.execPath, [cli, 'migrate', 'deploy', '--schema', schemaPath()], {
    DATABASE_URL: env.DATABASE_URL,
  });
}
