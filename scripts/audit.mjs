#!/usr/bin/env node
// `npm audit` for production dependencies, failing from `high` up.
//
//   node scripts/audit.mjs [directory]
//
// npm has no way to accept one advisory, only a whole severity, so the accepted
// ones are listed here with the reason. An entry covers those advisories only,
// while every path to the package goes through `via`, and expires: it is a
// decision to look again, not to forget.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAILING = new Set(['high', 'critical']);
const ACCEPTED = [
  {
    package: 'node-forge',
    via: '@parse/node-apn',
    until: '2027-06-30',
    advisories: [
      'GHSA-q5xr-2c22-5qfr',
      'GHSA-4f2g-8g52-xpr2',
      'GHSA-hvfg-x766-5wj9',
      'GHSA-6pgf-8pq2-6hv6',
      'GHSA-fmgx-xj44-xhxr',
      'GHSA-6jp5-wpxx-g65c',
      'GHSA-wh4r-fjr5-fj52',
      'GHSA-7v6x-962f-pq9p',
    ],
    reason:
      'No patched release. node-apn uses it to parse certificate files, and Motherbase only configures a .p8 token key, so nothing remote reaches it.',
  },
];

// npm's effects only lists parents affected by the advisory. Verify the
// actual production dependencies too, including parents npm did not flag.
export function applicableExceptions(packages, accepted = ACCEPTED) {
  return accepted.filter(({ package: name, via }) => {
    const parents = Object.entries(packages).filter(([, pkg]) =>
      !pkg.dev && [pkg.dependencies, pkg.optionalDependencies, pkg.peerDependencies].some(deps => deps?.[name])
    );
    return parents.length > 0 && parents.every(([path]) => path.endsWith(`node_modules/${via}`));
  });
}

/** The advisories that must fail the build, as printable lines. */
export function failures(report, today = new Date().toISOString().slice(0, 10), accepted = ACCEPTED) {
  const lines = [];
  for (const [name, entry] of Object.entries(report.vulnerabilities ?? {})) {
    const advisories = entry.via.filter(via => typeof via === 'object' && FAILING.has(via.severity));
    if (!advisories.length) continue; // only affected through another package, listed on its own
    const exception = accepted.find(({ package: pkg, via }) =>
      pkg === name && entry.effects?.length && entry.effects.every(parent => parent === via)
    );
    // A direct dependency is ours to replace, whatever else pulls it in.
    const holds = exception && !entry.isDirect && today <= exception.until;
    for (const { severity, title, url } of advisories) {
      if (holds && exception.advisories.includes(url.split('/').pop())) continue;
      lines.push(`${severity}  ${name}  ${title}  ${url}`);
    }
    if (exception && today > exception.until) lines.push(`      the exception for ${name} expired on ${exception.until}`);
  }
  return lines;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { stdout, stderr } = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    cwd: process.argv[2] ?? '.',
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    report = {};
  }
  // An audit that could not run must not read as an audit that found nothing.
  if (!report.vulnerabilities) {
    console.error(`npm audit did not answer: ${report.message ?? stderr}`);
    process.exit(2);
  }
  const lock = JSON.parse(readFileSync(join(process.argv[2] ?? '.', 'package-lock.json'), 'utf8'));
  const lines = failures(report, undefined, applicableExceptions(lock.packages));
  if (lines.length) {
    console.error(`${lines.join('\n')}\n\nUpgrade the package, or accept it in scripts/audit.mjs with a reason and a date.`);
    process.exit(1);
  }
  console.log('No unaccepted high or critical advisory in production dependencies.');
}
