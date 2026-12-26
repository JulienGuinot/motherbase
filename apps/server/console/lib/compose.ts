import path from 'path';
import { parseEnv } from './env-file';
import { releaseTag } from './release';

export interface ComposeCtx {
  composeFile: string;
  envFile: string;
  project: string;
}

/**
 * Overlay merged into every project stack. It exists only to publish the
 * database port, which the base compose files deliberately leave unpublished.
 *
 * Included unconditionally rather than "when the project opted in", because
 * deciding that would mean reading the project's .env.prod before every compose
 * call. The overlay is written so that an absent DB_PORT is a harmless random
 * loopback port rather than an error, which makes the conditional unnecessary.
 * See the file's own header.
 */
export const DB_PORT_OVERLAY = 'docker-compose.db-port.yml';

function overlayFor(composeFile: string): string {
  return path.join(path.dirname(composeFile), DB_PORT_OVERLAY);
}

export type ComposeAction = 'up' | 'stop' | 'start' | 'restart' | 'down' | 'pull' | 'rebuild' | 'logs';

/**
 * The services of a project whose image comes from a registry, given its
 * `.env.prod`. api, db and edge-runtime are built and tagged by setup.sh, so
 * pulling them would query a registry where those images intentionally do not
 * exist, unless the operator pinned an API image of their own. May be empty,
 * and `compose pull` with no service means all of them: do not run it then.
 */
export function registryServices(envText: string): string[] {
  const env = parseEnv(envText);
  const apiImage = env.get('API_IMAGE');
  return [
    ...(env.get('MINIO_REPLICAS') === '0' ? [] : ['minio', 'minio-init']),
    ...(apiImage && releaseTag(apiImage) === null ? ['api'] : []),
  ];
}

export function composeContextArgs(ctx: ComposeCtx): string[] {
  return [
    'compose',
    '-f',
    ctx.composeFile,
    '-f',
    overlayFor(ctx.composeFile),
    '--env-file',
    ctx.envFile,
    '-p',
    ctx.project,
  ];
}

export function composeArgs(ctx: ComposeCtx, action: ComposeAction, services: string[] = []): string[] {
  const base = composeContextArgs(ctx);
  switch (action) {
    case 'up':
      return [...base, 'up', '-d', '--remove-orphans'];
    case 'down':
      return [...base, 'down', '-v', '--remove-orphans'];
    case 'restart':
      // Unlike `compose restart`, this also recovers a stopped/removed stack and
      // reapplies its current configuration.
      return [...base, 'up', '-d', '--force-recreate', '--remove-orphans'];
    case 'start':
      return [...base, 'up', '-d', '--remove-orphans'];
    case 'pull':
      return [...base, 'pull', ...services];
    case 'rebuild':
      return [...base, 'up', '--build', '-d', '--remove-orphans'];
    case 'logs':
      return [...base, 'logs', '--no-color', '--tail', '200'];
    case 'stop':
      return [...base, 'down', '--remove-orphans'];
    default:
      return [...base, action];
  }
}
