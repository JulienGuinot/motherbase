import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// install.sh is what `curl -fsSL <site>/install.sh | bash` runs as root on a
// fresh VPS. These run the real script against a bundle served from disk.
const installScript = path.resolve(__dirname, '../../../install.sh');

let work: string;
let bundle: string;
let installDir: string;

function makeBundle() {
  const src = path.join(work, 'src');
  fs.mkdirSync(src);
  // Stands in for the real setup.sh: records how it was called.
  fs.writeFileSync(path.join(src, 'setup.sh'), '#!/usr/bin/env bash\necho "$@" > setup-args\n', { mode: 0o755 });
  bundle = path.join(work, 'bundle.tar.gz');
  spawnSync('tar', ['czf', bundle, '-C', src, 'setup.sh']);
}

function writeDigest(digest: string) {
  fs.writeFileSync(`${bundle}.sha256`, `${digest}\n`);
}

/** A `gh` that is signed in and gives this verdict on the bundle. */
function fakeGh(verdict: 0 | 1): Record<string, string> {
  const bin = path.join(work, 'bin');
  fs.mkdirSync(bin);
  const script = `#!/usr/bin/env bash\n[ "$1" = auth ] || [ "$3" = --help ] && exit 0\necho "$@" > "${work}/gh-args"\nexit ${verdict}\n`;
  fs.writeFileSync(path.join(bin, 'gh'), script, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}`, MOTHERBASE_BUNDLE_REPO: 'JulienGuinot/motherbase' };
}

/** A `gh` that nobody signed in to, as good as none. */
function signedOutGh(): Record<string, string> {
  const env = fakeGh(0);
  fs.writeFileSync(path.join(work, 'bin/gh'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
  return env;
}

function installWith(env: Record<string, string>, ...args: string[]) {
  return spawnSync('bash', [installScript, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env, MOTHERBASE_DIR: installDir, MOTHERBASE_BUNDLE_URL: `file://${bundle}` },
  });
}

// Never the real gh of whoever runs the tests.
const install = (...args: string[]) => installWith(signedOutGh(), ...args);

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-install-'));
  installDir = path.join(work, 'motherbase');
  makeBundle();
});

afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

describe('install.sh', () => {
  it('unpacks a verified bundle and runs setup.sh in VPS mode with the caller arguments', () => {
    writeDigest(createHash('sha256').update(fs.readFileSync(bundle)).digest('hex'));

    const result = install('--yes', '--skip-dns-check');

    expect(result.status, result.stderr).toBe(0);
    expect(fs.readFileSync(path.join(installDir, 'setup-args'), 'utf8').trim()).toBe('--prod --yes --skip-dns-check');
  });

  it('refuses a bundle whose digest does not match, before unpacking anything', () => {
    writeDigest('0'.repeat(64));

    const result = install('--yes');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('checksum mismatch');
    expect(fs.existsSync(path.join(installDir, 'setup.sh'))).toBe(false);
  });

  it('refuses to reinstall over an existing install and points at update.sh', () => {
    writeDigest(createHash('sha256').update(fs.readFileSync(bundle)).digest('hex'));
    fs.mkdirSync(installDir);
    fs.writeFileSync(path.join(installDir, '.env'), 'POSTGRES_PASSWORD=keep-me\n');

    const result = install('--yes');

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('./deploy/update.sh');
    expect(fs.readFileSync(path.join(installDir, '.env'), 'utf8')).toContain('keep-me');
  });

  describe('the build attestation', () => {
    beforeEach(() => writeDigest(createHash('sha256').update(fs.readFileSync(bundle)).digest('hex')));

    it('is checked against the repository when gh is signed in', () => {
      expect(installWith(fakeGh(0), '--yes').status).toBe(0);
      expect(fs.readFileSync(path.join(work, 'gh-args'), 'utf8')).toMatch(/^attestation verify .*bundle\.tar\.gz --repo JulienGuinot\/motherbase/);
    });

    it('stops the install when it does not verify', () => {
      const result = installWith(fakeGh(1), '--yes');
      expect(result.status).not.toBe(0);
      expect(fs.existsSync(path.join(installDir, 'setup.sh'))).toBe(false);
    });

    it('is left out for a bundle from elsewhere, unless its repository is named', () => {
      const result = installWith({ ...fakeGh(1), MOTHERBASE_BUNDLE_REPO: '' }, '--yes');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('MOTHERBASE_BUNDLE_REPO');
    });

    // Ubuntu 24.04 ships 2.45, which has no `attestation`: that is not a forged bundle.
    it('is reported as unchecked when gh is too old to do it', () => {
      const env = fakeGh(0);
      fs.writeFileSync(path.join(work, 'bin/gh'), '#!/usr/bin/env bash\n[ "$1" = auth ]\n', { mode: 0o755 });
      const result = installWith(env, '--yes');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('2.49 or later');
    });

    it('can be required, and is reported as unchecked otherwise', () => {
      const env = signedOutGh();
      const required = installWith({ ...env, MOTHERBASE_REQUIRE_ATTESTATION: '1' }, '--yes');
      expect(required.status).not.toBe(0);
      expect(fs.existsSync(path.join(installDir, 'setup.sh'))).toBe(false);
      const optional = installWith(env, '--yes');
      expect(optional.status).toBe(0);
      expect(optional.stdout).toContain('attestation not checked');
    });
  });
});
