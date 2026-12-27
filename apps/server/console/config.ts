import path from 'path';
import { SLUG_RE } from '../constants/regex.constants';
import { serverImages } from './lib/release';
// Shared with config/env.ts so the two configs cannot drift. This module does
// NOT import config/env.ts: that would validate the project env schema and exit
// on a missing DATABASE_URL, which the Console has no reason to hold.
import {
  composeFileFor,
  domainSuffixFor,
  parseConsoleMode,
  schemeFor,
  DEV_PROJECTS_DIR,
  PROD_PROJECTS_DIR,
} from '../config/mode-defaults';

const mode = parseConsoleMode(process.env.CONSOLE_MODE);
const dev = mode === 'dev';

const defaultComposeFile = composeFileFor(mode);
const defaultProjectsDir = dev ? path.resolve(process.cwd(), DEV_PROJECTS_DIR) : PROD_PROJECTS_DIR;

// The bcrypt hash contains '$' (e.g. $2b$10$...), which Docker Compose mangles via
// its ${} interpolation on both the --env-file flag and the env_file: directive.
// So we transport the hash base64-encoded (alphabet has no '$') and decode here.
// CONSOLE_ADMIN_PASSWORD_HASH (raw) stays as a fallback for non-Compose setups.
function envFlag(name: string): boolean {
  return /^(1|true|yes)$/i.test(process.env[name]?.trim() ?? '');
}

/** For switches that are on unless turned off: only an explicit "no" counts. */
function envEnabled(name: string): boolean {
  return !/^(0|false|no)$/i.test(process.env[name]?.trim() ?? '');
}

const GITHUB_RELEASES = 'https://api.github.com/repos/JulienGuinot/motherbase/releases/latest';

function updateChannel(value: string | undefined): string {
  const channel = value?.trim() || GITHUB_RELEASES;
  return /^(off|false|none)$/i.test(channel) ? '' : channel;
}

/** `acme/app=shop,acme/api=backend`. An entry that names no project is reported and dropped. */
export function parsePreviewRepos(value = ''): Map<string, string> {
  const repos = new Map<string, string>();
  for (const entry of value.split(',').map(part => part.trim()).filter(Boolean)) {
    const [repo, project] = entry.split('=').map(part => part.trim());
    if (/^[\w.-]+\/[\w.-]+$/.test(repo) && project && SLUG_RE.test(project)) repos.set(repo.toLowerCase(), project);
    else console.warn(`PREVIEW_REPOS: ignored "${entry}", expected owner/repo=project`);
  }
  return repos;
}

function resolveAdminPasswordHash(): string {
  const b64 = process.env.CONSOLE_ADMIN_PASSWORD_HASH_B64;
  const raw = b64
    ? Buffer.from(b64, 'base64').toString('utf8').trim()
    : (process.env.CONSOLE_ADMIN_PASSWORD_HASH ?? '');
  // Self-heal: a valid bcrypt hash ($2a/$2b/$2y$NN$...) never contains consecutive
  // '$'. If Compose interpolation or a stray escaping step doubled them ($$), collapse
  // back so login keeps working instead of failing with a corrupted hash.
  return raw.replace(/\$\$+/g, '$');
}

/**
 * Fail closed when the console would sign owner sessions with a weak or absent
 * secret. Called from the server bootstrap, not at import: an operator running
 * `node console/server.js` with no CONSOLE_JWT_SECRET must not silently fall
 * back to a constant anyone can read in this repo. The shipped compose files
 * already pass `${CONSOLE_JWT_SECRET:?required}`, so this only closes the
 * bare-node path.
 */
export function assertConsoleSecret(cfg: { mode: 'dev' | 'prod'; jwtSecret: string }): void {
  if (cfg.mode === 'dev') return;
  if (!cfg.jwtSecret) {
    throw new Error('CONSOLE_JWT_SECRET is required in prod mode (generate with `openssl rand -hex 32`)');
  }
  if (cfg.jwtSecret.length < 32) {
    throw new Error('CONSOLE_JWT_SECRET must be at least 32 characters (generate with `openssl rand -hex 32`)');
  }
}

export const consoleConfig = {
  mode,
  scheme: schemeFor(mode),
  domainSuffix: domainSuffixFor(mode, process.env.PLATFORM_DOMAIN_SUFFIX ?? ''),
  port: Number(process.env.CONSOLE_PORT ?? 5500),
  /** Where Traefik sends requests for a paused project. Reached over the Docker network only. */
  wakePort: Number(process.env.CONSOLE_WAKE_PORT ?? 5502),
  // No production fallback: this signs console owner sessions, and a hardcoded
  // default is a public credential. Empty in prod is rejected at boot by
  // assertConsoleSecret() rather than at import time (config is imported by
  // tests and tooling that never serve traffic).
  jwtSecret: process.env.CONSOLE_JWT_SECRET ?? (dev ? 'dev-console-secret' : ''),
  adminEmail: process.env.CONSOLE_ADMIN_EMAIL ?? 'admin@example.com',
  adminPasswordHash: resolveAdminPasswordHash(),
  // Missing means false so existing installations are never locked unexpectedly.
  adminPasswordTemporary: envFlag('CONSOLE_ADMIN_PASSWORD_TEMPORARY'),
  projectsDir: process.env.PROJECTS_DIR ?? defaultProjectsDir,
  apiImage: serverImages(process.env).API_IMAGE,
  // The release projects are created on and updated to. Written by setup.sh.
  images: serverImages(process.env),
  composeFile: path.resolve(
    process.env.COMPOSE_FILE ?? path.join(__dirname, '..', 'deploy', defaultComposeFile),
  ),
  traefikNetwork: process.env.TRAEFIK_NETWORK ?? 'traefik_proxy',
  certResolver: process.env.CERT_RESOLVER ?? 'letsencrypt',
  // Where the newest published version is read from: Motherbase's GitHub releases
  // unless the operator names another channel. `off` checks nothing.
  updateCheckUrl: updateChannel(process.env.UPDATE_CHECK_URL),
  // Off, the Console serves its API alone and is driven by the CLI. Next.js is
  // then never loaded, about a third of this process's memory.
  studioEnabled: envEnabled('CONSOLE_STUDIO_ENABLED'),
  // What a project gets when its creator does not say. Written by setup.sh when
  // the server is meant for a single project.
  newProjects: {
    edgeRuntime: envEnabled('PROJECT_EDGE_RUNTIME_DEFAULT'),
    realtime: envEnabled('PROJECT_REALTIME_DEFAULT'),
    minio: envEnabled('PROJECT_MINIO_DEFAULT'),
    // `dedicated` sizes the first project to the server instead of the small tier.
    sizing: process.env.PROJECT_SIZING === 'dedicated' ? 'dedicated' as const : 'shared' as const,
  },
  // A branch per pull request (services/preview.service.ts). Off without a
  // webhook secret, since a receiver with no secret verifies nothing, and
  // without a repository: an open receiver would let anyone who learns the URL
  // spend this host's disk.
  preview: {
    secret: process.env.PREVIEW_GITHUB_SECRET ?? '',
    // Needed only to comment on the pull request.
    githubToken: process.env.PREVIEW_GITHUB_TOKEN ?? '',
    repos: parsePreviewRepos(process.env.PREVIEW_REPOS),
    // Hours without a push before a branch is deleted. 0 keeps them.
    ttlHours: Number(process.env.PREVIEW_TTL_HOURS ?? 72),
  },
};
