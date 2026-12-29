'use client';

import { CheckCircle2, XCircle } from 'lucide-react';
import type { DnsCheck } from '@/shared/lib/api';

/** DNS records this project needs, and whether each one resolves. */
export function DnsChecksPanel({ checks }: { checks: DnsCheck[] }) {
  return (
    <div className="space-y-3">
      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-dim)', maxWidth: '72ch' }}>
        The records this project's domains need. Each one must resolve to this server before its URL answers.
      </p>
      <ul className="overflow-hidden border hairline" style={{ borderRadius: 'var(--radius-sm)' }}>
        {checks.map(check => {
          const color = check.ok ? 'var(--green)' : 'var(--danger)';
          const Icon = check.ok ? CheckCircle2 : XCircle;
          return (
            <li
              key={`${check.name}-${check.target}`}
              className="flex flex-col gap-1 border-b hairline px-3 py-2.5 last:border-b-0 sm:flex-row sm:items-center sm:gap-4"
            >
              <span className="flex shrink-0 items-center gap-2 text-[12.5px] sm:w-40">
                <Icon size={13} style={{ color }} aria-label={check.ok ? 'Resolves' : 'Does not resolve'} />
                {check.name}
              </span>
              <span className="mono min-w-0 flex-1 truncate text-[12px]" title={check.target} style={{ color: 'var(--text-dim)' }}>
                {check.target}
              </span>
              <span className="text-[12px] sm:text-right" style={{ color }}>{check.message}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
