import path from 'path';
import { pathToFileURL } from 'url';
import { beforeAll, describe, expect, it } from 'vitest';

// The gate CI runs on both lockfiles. What matters is what it does NOT let through.
type Failures = (report: unknown, today: string, accepted: unknown[]) => string[];
let failures: Failures;
let applicableExceptions: (packages: object, accepted: unknown[]) => unknown[];
beforeAll(async () => {
  ({ failures, applicableExceptions } = await import(pathToFileURL(path.resolve(__dirname, '../../../scripts/audit.mjs')).href));
});

const accepted = [{ package: 'forge', via: 'apn', until: '2027-01-01', advisories: ['GHSA-known'], reason: 'r' }];
const report = (entry: object, severity = 'high') => ({
  vulnerabilities: { forge: { isDirect: false, effects: ['apn'], via: [{ severity, title: 't', url: 'https://github.com/advisories/GHSA-known' }], ...entry } },
});

describe('the dependency audit gate', () => {
  it('checks production parents that npm audit might omit from effects', () => {
    const packages = { 'node_modules/apn': { dependencies: { forge: '*' } } };
    expect(applicableExceptions(packages, accepted)).toEqual(accepted);
    expect(applicableExceptions({}, accepted)).toEqual([]);
    const other = { optionalDependencies: { forge: '*' } };
    expect(applicableExceptions({ ...packages, 'node_modules/other': other }, accepted)).toEqual([]);
    expect(applicableExceptions({ ...packages, 'node_modules/other': { ...other, dev: true } }, accepted)).toEqual(accepted);
  });

  it('fails on high and critical, and not below', () => {
    expect(failures(report({}, 'critical'), '2026-12-30', [])).toHaveLength(1);
    expect(failures(report({}, 'moderate'), '2026-12-30', [])).toEqual([]);
  });

  it('accepts an exception only on the path it was granted for, and until its date', () => {
    expect(failures(report({}), '2026-12-30', accepted)).toEqual([]);
    expect(failures(report({ effects: [] }), '2026-12-30', accepted)).toHaveLength(1);
    expect(failures(report({ effects: ['apn', 'other'] }), '2026-12-30', accepted)).toHaveLength(1);
    const another = { via: [{ severity: 'critical', title: 't', url: 'https://github.com/advisories/GHSA-new' }] };
    expect(failures(report(another), '2026-12-30', accepted)).toHaveLength(1);
    expect(failures(report({ isDirect: true }), '2026-12-30', accepted)).toHaveLength(1);
    expect(failures(report({}), '2027-01-02', accepted).join()).toContain('expired');
  });
});
