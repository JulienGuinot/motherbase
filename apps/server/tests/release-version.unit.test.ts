import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The runtime image carries apps/server but not the root package.json, so the
// console reports this package's version (update.service readPackageVersion).
// A release that bumps only the root shipped v1.2.0 labelled v1.0.0.
describe('release version', () => {
  it('apps/server reports the same version as the release', () => {
    const read = (p: string) => JSON.parse(fs.readFileSync(path.join(__dirname, p), 'utf8')).version;
    expect(read('../package.json')).toBe(read('../../../package.json'));
  });
});
