#!/usr/bin/env node
// `npm audit` for production dependencies, failing from `high` up.
//
//   node scripts/audit.mjs [directory]
//
// npm has no way to accept one advisory, only a whole severity, so the accepted
// ones are listed here with the reason. An entry covers a package only while
// every path to it goes through `via`, and expires: it is a decision to look
// again, not to forget.
import { spawnSync } from 'node:child_process';

const FAILING = new Set(['high', 'critical']);
const ACCEPTED = [
  {
    package: 'node-forge',
    via: '@parse/node-apn',
    until: '2027-06-30',
    reason:
      'No patched release. node-apn uses it to parse certificate files, and Motherbase only configures a .p8 token key, so nothing remote reaches it.',
  },
];

/** The advisories that must fail the build, as printable lines. */
export function failures(report, today = new Date().toISOString().slice(0, 10), accepted = ACCEPTED) {
  const lines = [];
  for (const [name, entry] of Object.entries(report.vulnerabilities ?? {})) {
    const advisories = entry.via.filter(via => typeof via === 'object' && FAILING.has(via.severity));
    if (!advisories.length) continue; // only affected through another package, listed on its own
    const exception = accepted.find(({ package: pkg, via }) => pkg === name && entry.effects.every(parent => parent === via));
    // A direct dependency is ours to replace, whatever else pulls it in.
    if (exception && !entry.isDirect && today <= exception.until) continue;
    for (const { severity, title, url } of advisories) lines.push(`${severity}  ${name}  ${title}  ${url}`);
    if (exception && today > exception.until) lines.push(`      the exception for ${name} expired on ${exception.until}`);
  }
  return lines;
}

if (import.meta.url === `file://${process.argv[1]}`) {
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
  const lines = failures(report);
  if (lines.length) {
    console.error(`${lines.join('\n')}\n\nUpgrade the package, or accept it in scripts/audit.mjs with a reason and a date.`);
    process.exit(1);
  }
  console.log('No high or critical advisory in production dependencies.');
}
