import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

const setupScript = fs.readFileSync(path.resolve(__dirname, '../../../setup.sh'), 'utf8');

/** Runs one setup.sh function against a fake `docker` and returns the docker calls it made. */
function dockerCallsOf(fn: string, images: string[]): string[] {
  const body = setupScript.match(new RegExp(`^${fn}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0];
  if (!body) throw new Error(`${fn} not found in setup.sh`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-setup-'));
  const log = path.join(work, 'docker.log');
  fs.writeFileSync(path.join(work, 'docker'), [
    '#!/usr/bin/env bash',
    `echo "$*" >> "${log.replace(/\\/g, '/')}"`,
    `[ "$1" = images ] && printf '%s\\n' ${images.join(' ')}`,
    'exit 0',
  ].join('\n'), { mode: 0o755 });
  const script = `step(){ :; }; ok(){ :; }; warn(){ :; }\nMOTHERBASE_REGISTRY=ghcr.io/owner\n${body}\n${fn}\n`;
  spawnSync('bash', ['-c', script], { env: { ...process.env, PATH: `${work}${path.delimiter}${process.env.PATH}` } });
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
}

describe('superseded image cleanup', () => {
  // A pulled image was tagged twice and only the local tag ever moved, so every
  // old release stayed tagged and `docker image prune` (dangling only) kept it.
  it('untags leftover registry sha tags before pruning, and nothing else', () => {
    const calls = dockerCallsOf('prune_superseeded_images', [
      'ghcr.io/owner/motherbase-api:sha-old',
      'ghcr.io/owner/motherbase-edge-runtime:sha-old',
      'motherbase-api:1.0.0',
      'ghcr.io/other/motherbase-api:sha-old',
      'postgres:16',
    ]);
    const rmi = calls.find(call => call.startsWith('rmi'));
    expect(rmi).toBe('rmi ghcr.io/owner/motherbase-api:sha-old ghcr.io/owner/motherbase-edge-runtime:sha-old');
    expect(calls.indexOf(rmi!)).toBeLessThan(calls.indexOf('image prune -f'));
  });

  it('drops the registry tag of each image it pulls', () => {
    expect(setupScript).toContain('docker rmi "$MOTHERBASE_REGISTRY/motherbase-$name:sha-$sha"');
  });
});

describe('project releases', () => {
  const functions = ['release_of_image', 'tag_release', 'set_project_env', 'pin_vps_projects', 'tag_project_release', 'prune_unused_releases'];

  /** Runs `command` against fake images and the given project env files; returns docker calls and the files after. */
  function run(command: string, projects: Record<string, string>, { images = [] as string[], releases = {} as Record<string, string> } = {}) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-release-'));
    const root = path.join(work, 'projects');
    for (const [name, env] of Object.entries(projects)) {
      fs.mkdirSync(path.join(root, name), { recursive: true });
      fs.writeFileSync(path.join(root, name, '.env.prod'), env);
      if (releases[name]) fs.writeFileSync(path.join(root, name, 'release.json'), releases[name]);
    }
    const log = path.join(work, 'docker.log');
    fs.writeFileSync(path.join(work, 'docker'), [
      '#!/usr/bin/env bash',
      `echo "$*" >> "${log}"`,
      '[ "$1" = run ] && echo 1.5.0',
      `[ "$1" = images ] && printf '%s\\n' ${images.join(' ')}`,
      'exit 0',
    ].join('\n'), { mode: 0o755 });
    const body = functions.map(name => setupScript.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]).join('\n').replaceAll('/srv/projects', root);
    const script = [
      'set -euo pipefail',
      'step(){ :; }; ok(){ :; }; warn(){ :; }; die(){ echo "$1" >&2; exit 1; }',
      'SUDO= MODE=vps API_IMAGE=motherbase-api:1.0.0 EDGE_RUNTIME_IMAGE=motherbase-edge-runtime:1.0.0 POSTGRES_IMAGE=motherbase-postgres:1.0.0',
      'PROJECT_API_IMAGE=motherbase-api:1.6.0-new PROJECT_EDGE_RUNTIME_IMAGE=motherbase-edge-runtime:1.6.0-new PROJECT_POSTGRES_IMAGE=motherbase-postgres:1.6.0-new',
      body,
      command,
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], { cwd: work, encoding: 'utf8', env: { ...process.env, PATH: `${work}${path.delimiter}${process.env.PATH}` } });
    expect(result.status, result.stderr).toBe(0);
    const after = Object.fromEntries(Object.keys(projects).map(name => [name, fs.readFileSync(path.join(root, name, '.env.prod'), 'utf8')]));
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    fs.rmSync(work, { recursive: true, force: true });
    return { calls, after };
  }

  // Updating the platform used to recreate the API of every running project,
  // while the README promised that a client's project stays where it is.
  it('pins projects to the images they run before the build replaces them, and recreates none', () => {
    const { calls, after } = run('pin_vps_projects', {
      old: 'JWT_SECRET=a\nAPI_IMAGE=motherbase-api:1.0.0\n',
      older: 'JWT_SECRET=b\n',
      pinned: 'API_IMAGE=motherbase-api:1.4.0-abc\n',
      custom: 'API_IMAGE=ghcr.io/acme/api:2\n',
    });
    for (const name of ['old', 'older']) {
      expect(after[name].match(/^\w+_IMAGE=.*/gm)).toEqual([
        'API_IMAGE=motherbase-api:1.5.0-installed',
        'EDGE_RUNTIME_IMAGE=motherbase-edge-runtime:1.5.0-installed',
        'POSTGRES_IMAGE=motherbase-postgres:1.5.0-installed',
      ]);
      expect(after[name]).toContain('JWT_SECRET=');
    }
    expect(after.pinned).toBe('API_IMAGE=motherbase-api:1.4.0-abc\n');
    expect(after.custom).toBe('API_IMAGE=ghcr.io/acme/api:2\n');
    expect(calls).toContain('tag motherbase-api:1.0.0 motherbase-api:1.5.0-installed');
    expect(calls.some(call => call.startsWith('compose'))).toBe(false);

    const start = setupScript.indexOf('start_vps() {');
    const order = ['pin_vps_projects', 'build_images', 'tag_project_release', 'ensure_console_env'].map(name => setupScript.indexOf(`  ${name}\n`, start));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('gives the new release its own tag', () => {
    const { calls } = run('echo 0123456789abcdef > VERSION; tag_project_release', {});
    expect(calls).toContain('tag motherbase-postgres:1.0.0 motherbase-postgres:1.5.0-0123456789ab');
  });

  it('deletes only the releases no project runs or can go back to', () => {
    const { calls } = run('prune_unused_releases', { shop: 'API_IMAGE=motherbase-api:1.5.0-run\n' }, {
      images: ['1.0.0', '1.3.0-gone', '1.4.0-back', '1.5.0-run', '1.6.0-new'].map(tag => `motherbase-api:${tag}`),
      releases: { shop: '{"previous":{"API_IMAGE":"motherbase-api:1.4.0-back"}}' },
    });
    expect(calls.filter(call => call.startsWith('rmi'))).toEqual(['rmi motherbase-api:1.3.0-gone']);
  });
});

describe('single-project choices', () => {
  const bashFunction = (name: string) => {
    const body = setupScript.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0];
    if (!body) throw new Error(`${name} not found in setup.sh`);
    return body;
  };

  /** Runs the prompt with `answers` on stdin, then returns the resulting deploy/console/.env. */
  function consoleEnvAfter({ answers = '', stored = '', vars = '' }: { answers?: string; stored?: string; vars?: string }) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-single-'));
    const envFile = path.join(work, 'deploy', 'console', '.env');
    fs.mkdirSync(path.dirname(envFile), { recursive: true });
    fs.writeFileSync(envFile, stored);
    const functions = ['section', 'ask_yn', 'ask_choice', 'get_env_file', 'set_env_file', 'ask_service', 'collect_project_count', 'persist_project_choices'];
    const script = [
      'set -euo pipefail',
      'BOLD= DIM= RST= ASSUME_YES=0 SINGLE_PROJECT=0',
      'CONSOLE_STUDIO_ENABLED= PROJECT_EDGE_RUNTIME_DEFAULT= PROJECT_REALTIME_DEFAULT= PROJECT_MINIO_DEFAULT= PROJECT_SIZING=',
      'warn(){ :; }',
      vars,
      ...functions.map(name => name === 'section' ? 'section(){ :; }' : bashFunction(name)),
      'collect_project_count',
      'persist_project_choices deploy/console/.env',
    ].join('\n');
    const run = spawnSync('bash', ['-c', script], { cwd: work, input: answers, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    const written = fs.readFileSync(envFile, 'utf8').trim();
    fs.rmSync(work, { recursive: true, force: true });
    return written ? Object.fromEntries(written.split('\n').map(line => line.split('='))) : {};
  }
  const lean = { CONSOLE_STUDIO_ENABLED: 'false', PROJECT_EDGE_RUNTIME_DEFAULT: 'false', PROJECT_REALTIME_DEFAULT: 'false', PROJECT_MINIO_DEFAULT: 'true', PROJECT_SIZING: 'dedicated' };
  const asFile = (values: Record<string, string>) => Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join('');

  it('writes nothing for several projects, which is the default', () => {
    expect(consoleEnvAfter({ answers: '\n' })).toEqual({});
    expect(consoleEnvAfter({ vars: 'ASSUME_YES=1' })).toEqual({});
  });

  it('stores one answer per service, off unless asked for, except MinIO', () => {
    expect(consoleEnvAfter({ answers: 'one\n\ny\n\nn\n' })).toEqual({ ...lean, PROJECT_EDGE_RUNTIME_DEFAULT: 'true', PROJECT_MINIO_DEFAULT: 'false' });
    expect(consoleEnvAfter({ vars: 'ASSUME_YES=1 SINGLE_PROJECT=1' })).toEqual(lean);
  });

  it('keeps earlier choices on a rerun, and undoes them when the answer becomes many', () => {
    const stored = { ...lean, PROJECT_REALTIME_DEFAULT: 'true' };
    expect(consoleEnvAfter({ stored: asFile(stored), vars: 'ASSUME_YES=1 SINGLE_PROJECT=1' })).toEqual(stored);
    expect(consoleEnvAfter({ stored: asFile(stored), answers: 'many\n' })).toEqual({
      CONSOLE_STUDIO_ENABLED: 'true', PROJECT_EDGE_RUNTIME_DEFAULT: 'true', PROJECT_REALTIME_DEFAULT: 'true', PROJECT_MINIO_DEFAULT: 'true', PROJECT_SIZING: 'shared',
    });
  });
});
