import path from 'path';
import { SLUG_RE } from '../../constants/regex.constants';
import { errorMessage } from '../../lib/errors';
import { composeArgs, composeContextArgs, ComposeAction } from '../lib/compose';
import {
  buildManifest,
  renderEnvProd,
  CreateProjectInput,
  SecretGen,
  ResourceLimits,
  ProjectConfig,
  PROJECT_CONFIG_ENV,
  projectConfigPatchSchema,
  projectConfigSchema,
  DEFAULT_LIMITS,
  limitsToEnv,
  parseLimits,
  meteredLimits,
  allocateDbPort,
  parseDbPort,
  apiPortFor,
  generateSecret,
  DEFAULT_RUNTIME_OPTIONS,
  parseRuntimeOptions,
  runtimeOptionsToEnv,
  type RuntimeOptions,
  type BranchInfo,
} from '../lib/manifest';
import { LogBuffer } from '../../lib/log-buffer';
import type { ConsoleFs, ExecFn } from '../lib/ports';
import { imagesBeside, projectImages, releaseTag, serverImages, type ProjectImages } from '../lib/release';


const SHELL_SERVICES = new Set(['api', 'db', 'minio', 'minio-init']);

function quoteArg(arg: string): string {
  return /\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

type Fsx = Pick<ConsoleFs, 'mkdir' | 'writeFile' | 'chmod'> & Partial<Pick<ConsoleFs, 'readFile' | 'readdir' | 'rm'>>;

function parseEnv(env: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of env.split('\n')) {
    const separator = line.indexOf('=');
    if (separator > 0) values.set(line.slice(0, separator), line.slice(separator + 1).trim());
  }
  return values;
}

function rewriteEnv(env: string, vars: Record<string, string>): string {
  const seen = new Set<string>();
  const trailingBlank = env.endsWith('\n');
  const lines = env.split('\n').map(line => {
    const separator = line.indexOf('=');
    if (separator <= 0) return line;
    const key = line.slice(0, separator);
    if (!(key in vars)) return line;
    seen.add(key);
    return `${key}=${vars[key]}`;
  });
  const missing = Object.entries(vars)
    .filter(([key]) => !seen.has(key))
    .map(([key, value]) => `${key}=${value}`);
  if (missing.length) {
    if (trailingBlank && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, ...missing);
    else lines.push(...missing);
  }
  return lines.join('\n');
}

export class Orchestrator {
  private readonly projectQueues = new Map<string, Promise<void>>();

  constructor(
    private cfg: { composeFile: string; projectsDir: string; scheme?: 'http' | 'https'; domainSuffix?: string; traefikNetwork?: string; certResolver?: string; apiImage?: string; images?: ProjectImages; newProjects?: Pick<RuntimeOptions, 'edgeRuntime' | 'realtime'> },
    private fsx: Fsx,
    private exec: ExecFn,
    private gen?: SecretGen,
    private logs?: LogBuffer,
  ) {}

  private assertProjectName(name: string): void {
    if (!SLUG_RE.test(name)) throw new Error('invalid project name: ' + name);
  }

  private async serialize<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.projectQueues.get(name) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    const settled = current.then(() => undefined, () => undefined);
    this.projectQueues.set(name, settled);
    try {
      return await current;
    } finally {
      if (this.projectQueues.get(name) === settled) this.projectQueues.delete(name);
    }
  }

  private dir(name: string) {
    this.assertProjectName(name);
    return path.join(this.cfg.projectsDir, name);
  }

  private envFile(name: string) {
    return path.join(this.dir(name), '.env.prod');
  }

  private manifestFile(name: string) {
    return path.join(this.dir(name), 'manifest.json');
  }

  private ctx(name: string) {
    return { composeFile: this.cfg.composeFile, envFile: this.envFile(name), project: name };
  }

  private async run(name: string, action: ComposeAction) {
    this.assertProjectName(name);
    return this.serialize(name, async () => {
      const result = await this.runDockerAction(name, action);
      // An operator's Stop is not a pause: no request may start the project again.
      if (action === 'stop') await this.markPaused(name, null);
      return result;
    });
  }

  private async markPaused(name: string, at: Date | null): Promise<void> {
    if (!this.fsx.readFile) return;
    const manifest = JSON.parse(await this.fsx.readFile(this.manifestFile(name), 'utf8').catch(() => 'null'));
    if (!manifest || Boolean(manifest.pausedAt) === Boolean(at)) return;
    await this.fsx.writeFile(this.manifestFile(name), JSON.stringify({ ...manifest, pausedAt: at?.toISOString() }, null, 2));
  }

  /**
   * Fills in what an older `.env.prod` lacks, once. Every compose call routes
   * through here.
   *
   * - EDGE_RUNTIME_TOKEN: projects created before edge functions ran in the
   *   Deno sidecar have none, and the compose file refuses to interpolate
   *   without one.
   * - API_PORT: projects created before the dev API port existed. Derived from
   *   their DB_PORT, so it is the same port a fresh project would get.
   */
  private async ensureEnvBackfill(name: string): Promise<void> {
    if (!this.fsx.readFile) return;
    const env = await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => null);
    if (env === null) return;
    const values = parseEnv(env);
    const missing: Record<string, string> = {};
    if (!values.get('EDGE_RUNTIME_TOKEN')) missing.EDGE_RUNTIME_TOKEN = (this.gen ?? generateSecret)(32);
    const dbPort = parseDbPort(env);
    if (dbPort !== undefined && !values.get('API_PORT')) missing.API_PORT = String(apiPortFor(dbPort));
    if (!Object.keys(missing).length) return;
    await this.fsx.writeFile(this.envFile(name), rewriteEnv(env, missing), { mode: 0o600 });
    await this.fsx.chmod(this.envFile(name), 0o600);
  }

  private async runDockerAction(name: string, action: ComposeAction) {
    await this.ensureEnvBackfill(name);
    const shouldLog = action !== 'logs';
    if (shouldLog) this.logs?.push({ level: 'info', source: 'console', message: `${action} project ${name}` });
    try {
      const pullApi = action === 'pull' && releaseTag((await this.readImages(name)).API_IMAGE) === null;
      const result = await this.exec('docker', composeArgs(this.ctx(name), action, { pullApi }), { cwd: path.dirname(this.cfg.composeFile) });
      const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
      if (shouldLog) this.logs?.push({ level: 'info', source: 'console', message: `${action} project ${name} completed${detail ? `\n${detail}` : ''}` });
      return result;
    } catch (err) {
      if (shouldLog) this.logs?.push({ level: 'error', source: 'console', message: `${action} project ${name} failed: ${errorMessage(err)}` });
      throw err;
    }
  }

  /**
   * Host ports already claimed by other projects' `.env.prod`.
   *
   * Read from disk rather than from a counter, because the .env files are the
   * only durable record: a console restart, a manual edit or a project restored
   * from a backup all have to be visible here, and a counter would hand out a
   * port that is already bound.
   */
  private async takenDbPorts(): Promise<number[]> {
    if (!this.fsx.readdir || !this.fsx.readFile) return [];
    const names = await this.fsx.readdir(this.cfg.projectsDir).catch(() => [] as string[]);
    const ports: number[] = [];
    for (const name of names) {
      if (!SLUG_RE.test(name)) continue;
      const env = await this.fsx.readFile(path.join(this.cfg.projectsDir, name, '.env.prod'), 'utf8').catch(() => '');
      const port = parseDbPort(env);
      if (port !== undefined) ports.push(port);
    }
    return ports;
  }

  /**
   * `inherited` is written beside the generated variables before the first
   * start: what the organization or the server gives every project. Not in the
   * manifest, which the console renders, because some of it is credentials.
   */
  async create(input: CreateProjectInput, inherited: Record<string, string> = {}) {
    // Allocated here rather than in buildManifest: it is the only field that
    // depends on what the other projects on this host already hold, and
    // buildManifest is a pure function that several tests rely on staying one.
    const dbPort = input.dbPort ?? allocateDbPort(await this.takenDbPorts());
    const m = buildManifest({ ...input, dbPort }, this.gen, {
      scheme: this.cfg.scheme,
      domainSuffix: this.cfg.domainSuffix,
      certResolver: this.cfg.certResolver,
      apiImage: this.cfg.apiImage,
      runtimeDefaults: this.cfg.newProjects,
    });
    const images = imagesBeside(m.apiImage, this.cfg.images ?? serverImages({}));
    const dir = this.dir(m.name);
    await this.fsx.mkdir(dir, { recursive: true });
    await this.fsx.writeFile(this.envFile(m.name), rewriteEnv(renderEnvProd(m), { ...images, ...inherited }), { mode: 0o600 });
    await this.fsx.chmod(this.envFile(m.name), 0o600);
    await this.fsx.writeFile(
      path.join(dir, 'manifest.json'),
      JSON.stringify(
        {
          ...m,
          jwtSecret: undefined,
          postgresPassword: undefined,
          configEncryptionKey: undefined,
          platformServiceToken: undefined,
          edgeRuntimeToken: undefined,
          minioRootPassword: undefined,
        },
        null,
        2,
      ),
    );
    try {
      await this.run(m.name, 'up');
    } catch (err) {
      // The directory is what makes a project exist (registry, name checks), so
      // a stack that never came up must not leave it behind: the next attempt
      // would be refused as "already exists". If the teardown fails too, the
      // directory stays so Delete can retry it, rather than a recreated stack
      // inheriting half-initialised volumes. The up error is what gets reported.
      await this.destroy(m.name).catch(cleanupErr => {
        this.logs?.push({ level: 'error', source: 'console', message: `cleanup of ${m.name} failed: ${errorMessage(cleanupErr)}` });
      });
      throw err;
    }
    return m;
  }

  start(name: string) {
    return this.run(name, 'start');
  }

  stop(name: string) {
    return this.run(name, 'stop');
  }

  /** Stop a project the next request starts again (see WakeService). */
  async pause(name: string) {
    this.assertProjectName(name);
    return this.serialize(name, async () => {
      // Marked first: a crash in between must not leave it stopped for good.
      await this.markPaused(name, new Date());
      return this.runDockerAction(name, 'stop');
    });
  }

  restart(name: string) {
    return this.run(name, 'restart');
  }

  /** Refresh a project running images pulled from a registry. Motherbase's own releases go through ProjectReleaseService. */
  async update(name: string) {
    await this.run(name, 'pull');
    return this.run(name, 'up');
  }

  /** The images the project runs, as `.env.prod` pins them. */
  async readImages(name: string): Promise<ProjectImages> {
    const env = this.fsx.readFile ? await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '') : '';
    return projectImages(parseEnv(env));
  }

  /** Move the project to other images and recreate what changed. */
  async switchImages(name: string, images: ProjectImages): Promise<void> {
    this.assertProjectName(name);
    await this.serialize(name, async () => {
      if (!this.fsx.readFile) throw new Error('project configuration storage is unavailable');
      const env = await this.fsx.readFile(this.envFile(name), 'utf8');
      await this.fsx.writeFile(this.envFile(name), rewriteEnv(env, { ...images }), { mode: 0o600 });
      await this.fsx.chmod(this.envFile(name), 0o600);
      const manifest = JSON.parse(await this.fsx.readFile(this.manifestFile(name), 'utf8'));
      await this.fsx.writeFile(this.manifestFile(name), JSON.stringify({ ...manifest, apiImage: images.API_IMAGE }, null, 2));
      await this.runDockerAction(name, 'up');
    });
  }

  /** Current resource limits for a project, read from its `.env.prod`. Missing vars
   *  (older projects) fall back to the Small-tier defaults. */
  async readLimits(name: string): Promise<ResourceLimits> {
    if (!this.fsx.readFile) return { ...DEFAULT_LIMITS };
    const env = await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '');
    return parseLimits(env);
  }

  /** The limits usage is metered against: {@link readLimits} minus a turned-off edge runtime. */
  async readMeteredLimits(name: string): Promise<ResourceLimits> {
    if (!this.fsx.readFile) return { ...DEFAULT_LIMITS };
    const env = await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '');
    return meteredLimits(parseLimits(env), parseRuntimeOptions(env));
  }

  /** Effective editable project configuration. `.env.prod` is authoritative;
   * manifest.json and platform defaults only fill fields missing on old projects. */
  async readConfig(name: string): Promise<ProjectConfig> {
    if (!this.fsx.readFile) throw new Error('project configuration storage is unavailable');
    const env = await this.fsx.readFile(this.envFile(name), 'utf8');
    const values = parseEnv(env);
    let manifest: Record<string, unknown> = {};
    try {
      manifest = JSON.parse(await this.fsx.readFile(this.manifestFile(name), 'utf8'));
    } catch {
      // Old projects may not have a readable public manifest; the env remains canonical.
    }
    const from = (field: keyof ProjectConfig) => values.get(PROJECT_CONFIG_ENV[field])
      ?? (typeof manifest[field] === 'string' ? manifest[field] as string : undefined);
    const domain = from('domain') ?? '';
    const suffix = domain.includes('.') ? domain.slice(domain.indexOf('.') + 1) : 'localhost';
    const scheme = this.cfg.scheme ?? 'https';
    return projectConfigSchema.parse({
      domain,
      storageDomain: from('storageDomain') ?? `${name}-storage.${suffix}`,
      minioConsoleDomain: from('minioConsoleDomain') ?? `${name}-minio.${suffix}`,
      corsOrigins: from('corsOrigins') ?? `${scheme}://${domain}`,
      apiImage: from('apiImage') ?? this.cfg.apiImage ?? 'motherbase-api:1.0.0',
      certResolver: from('certResolver') ?? this.cfg.certResolver ?? 'letsencrypt',
    });
  }

  /** Persist a validated partial config without touching secrets, mirror its public
   * representation into manifest.json, then recreate the stack. */
  async writeConfig(name: string, patch: Partial<ProjectConfig>): Promise<ProjectConfig> {
    this.assertProjectName(name);
    const cleanPatch = projectConfigPatchSchema.parse(patch);
    return this.serialize(name, async () => {
      if (!this.fsx.readFile) throw new Error('project configuration storage is unavailable');
      const current = await this.readConfig(name);
      const next = projectConfigSchema.parse({ ...current, ...cleanPatch });
      const env = await this.fsx.readFile(this.envFile(name), 'utf8');
      const rawManifest = await this.fsx.readFile(this.manifestFile(name), 'utf8');
      const manifest = JSON.parse(rawManifest);
      const vars = Object.fromEntries(
        (Object.keys(PROJECT_CONFIG_ENV) as Array<keyof ProjectConfig>)
          .map(field => [PROJECT_CONFIG_ENV[field], next[field]]),
      );

      await this.fsx.writeFile(this.envFile(name), rewriteEnv(env, vars), { mode: 0o600 });
      await this.fsx.chmod(this.envFile(name), 0o600);
      await this.fsx.writeFile(this.manifestFile(name), JSON.stringify({ ...manifest, ...next }, null, 2));
      await this.runDockerAction(name, 'up');
      return next;
    });
  }

  /**
   * Rewrite ONLY the six limit vars in `.env.prod` (preserving everything else and
   * mode 0o600), mirror the merged limits into manifest.json for visibility, then
   * recreate the stack so the new caps take effect. Partial patches only touch the
   * services provided. Returns the applied (merged) limits.
   */
  async writeLimits(name: string, patch: Partial<ResourceLimits>): Promise<ResourceLimits> {
    const current = await this.readLimits(name);
    const next: ResourceLimits = { ...current, ...patch };

    const env = this.fsx.readFile ? await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '') : '';
    const vars = limitsToEnv(next);
    await this.fsx.writeFile(this.envFile(name), rewriteEnv(env, vars), { mode: 0o600 });
    await this.fsx.chmod(this.envFile(name), 0o600);

    // Best-effort manifest.json sync (non-fatal: env is the source of truth).
    if (this.fsx.readFile) {
      try {
        const raw = await this.fsx.readFile(this.manifestFile(name), 'utf8');
        const m = JSON.parse(raw);
        m.limits = next;
        await this.fsx.writeFile(this.manifestFile(name), JSON.stringify(m, null, 2));
      } catch {
        // manifest missing/corrupt: skip, the .env.prod rewrite already succeeded.
      }
    }

    // Limits only require container recreation. No pull: the motherbase-api/db
    // images are intentionally local and a pull would fail on them.
    await this.run(name, 'up');
    return next;
  }

  /**
   * Rewrite a named set of vars in `.env.prod` (preserving everything else and
   * mode 0o600) and recreate the stack so the API picks them up. A stopped
   * project stays stopped, and reads them on its next start.
   *
   * Unlike writeLimits this mirrors nothing into manifest.json: the callers
   * push the organization's AI key and the backup destination, and manifest.json is the file the console
   * reads back and renders. A credential belongs in `.env.prod`, which is 0600
   * and already holds JWT_SECRET and the database password, and nowhere else.
   */
  async writeEnvVars(name: string, vars: Record<string, string>): Promise<void> {
    this.assertProjectName(name);
    const env = this.fsx.readFile ? await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '') : '';
    await this.fsx.writeFile(this.envFile(name), rewriteEnv(env, vars), { mode: 0o600 });
    await this.fsx.chmod(this.envFile(name), 0o600);
    if (await this.isRunning(name)) await this.run(name, 'up');
  }

  private async isRunning(name: string): Promise<boolean> {
    const { stdout } = await this.exec('docker', ['ps', '--format', '{{.Names}}']);
    return stdout.split('\n').some(container => container.trim().startsWith(`${name}-api-`));
  }

  /** A project's runtime switches, read from its `.env.prod`. */
  async readRuntimeOptions(name: string): Promise<RuntimeOptions> {
    if (!this.fsx.readFile) return { ...DEFAULT_RUNTIME_OPTIONS };
    const env = await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '');
    return parseRuntimeOptions(env);
  }

  /**
   * Persist the runtime switches. The edge switch is a container that has to
   * appear or go and the realtime one is read by the API at boot, so either
   * reapplies the stack (`up` removes a service scaled to 0 and recreates one
   * whose environment changed), but only when `apply` says the project is running: reapplying a stopped
   * project would start it. A stopped one picks the change up on its next start.
   * The auto-pause delay is read by the Console alone and needs no container.
   */
  async writeRuntimeOptions(name: string, patch: Partial<RuntimeOptions>, { apply }: { apply: boolean }): Promise<RuntimeOptions> {
    this.assertProjectName(name);
    return this.serialize(name, async () => {
      if (!this.fsx.readFile) throw new Error('project configuration storage is unavailable');
      const env = await this.fsx.readFile(this.envFile(name), 'utf8');
      const current = parseRuntimeOptions(env);
      const next: RuntimeOptions = { ...current, ...patch };
      await this.fsx.writeFile(this.envFile(name), rewriteEnv(env, runtimeOptionsToEnv(next)), { mode: 0o600 });
      await this.fsx.chmod(this.envFile(name), 0o600);
      const changed = next.edgeRuntime !== current.edgeRuntime || next.realtime !== current.realtime;
      if (apply && changed) await this.runDockerAction(name, 'up');
      return next;
    });
  }

  /** One variable of a project's `.env.prod`, e.g. the key a data branch must inherit. */
  async readEnvVar(name: string, key: string): Promise<string | undefined> {
    if (!this.fsx.readFile) return undefined;
    const env = await this.fsx.readFile(this.envFile(name), 'utf8').catch(() => '');
    return parseEnv(env).get(key) || undefined;
  }

  /**
   * Merge fields into a branch project's `branch` record in manifest.json.
   * Serialized with the project's compose calls, so a status written while a
   * create or reset is still running cannot interleave with its own writes.
   */
  async updateBranchInfo(name: string, patch: Partial<BranchInfo>): Promise<BranchInfo> {
    this.assertProjectName(name);
    return this.serialize(name, async () => {
      if (!this.fsx.readFile) throw new Error('project manifest storage is unavailable');
      const manifest = JSON.parse(await this.fsx.readFile(this.manifestFile(name), 'utf8'));
      if (!manifest.branch) throw new Error(`${name} is not a branch`);
      manifest.branch = { ...manifest.branch, ...patch };
      await this.fsx.writeFile(this.manifestFile(name), JSON.stringify(manifest, null, 2));
      return manifest.branch as BranchInfo;
    });
  }

  rebuild(name: string) {
    return this.run(name, 'rebuild');
  }

  async destroy(name: string) {
    await this.run(name, 'down');
    await this.fsx.rm?.(this.dir(name), { recursive: true, force: true });
  }

  logsFor(name: string) {
    return this.run(name, 'logs');
  }

  shell(name: string, service = 'api') {
    this.assertProjectName(name);
    if (!SHELL_SERVICES.has(service)) throw new Error(`invalid compose service: ${service}`);
    const args = composeContextArgs(this.ctx(name));
    // The API runs as `node` and owns its two volumes; `exec` would otherwise
    // land as a root that cap_drop: ALL has left without DAC_OVERRIDE, so it
    // could not read the backups or the assistant store the server writes. The
    // other services run as their own image users and are unaffected.
    const asUser = service === 'api' ? ['--user', 'node'] : [];
    const exec = ['exec', ...asUser, service, 'sh'];
    return {
      cwd: path.dirname(this.cfg.composeFile),
      command: ['docker', ...args, ...exec].map(quoteArg).join(' '),
      args: [...args, ...exec],
      service,
    };
  }
}
