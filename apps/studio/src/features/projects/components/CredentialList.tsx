'use client';

import { useState, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import CopyButton from '@/shared/ui/CopyButton';

export type Credential = { label: string; value: string; secret?: boolean };

/**
 * Key/value rows an operator copies into another tool: a connection URI, an
 * access key pair. Secrets stay masked until revealed, and every row copies the
 * real value whether it is masked or not.
 */
export function CredentialList({ title, items }: { title: ReactNode; items: Credential[] }) {
  const [revealed, setRevealed] = useState(false);
  const hasSecret = items.some(item => item.secret);

  return (
    <div className="overflow-hidden border hairline" style={{ borderRadius: 'var(--radius-sm)', background: 'var(--code-bg)' }}>
      <div
        className="flex min-h-9 items-center justify-between gap-2 border-b hairline px-3 py-1"
        style={{ background: 'color-mix(in srgb, var(--text) 4%, transparent)' }}
      >
        <span className="text-[11px]" style={{ color: 'var(--text-mute)' }}>{title}</span>
        {hasSecret && (
          <button type="button" className="btn btn-ghost" onClick={() => setRevealed(r => !r)} aria-pressed={revealed}>
            {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
            {revealed ? 'Hide secrets' : 'Reveal secrets'}
          </button>
        )}
      </div>
      <dl>
        {items.map(item => (
          <div
            key={item.label}
            className="flex flex-col gap-0.5 border-b hairline px-3 py-2 last:border-b-0 sm:flex-row sm:items-center sm:gap-3"
          >
            <dt className="shrink-0 text-[12px] sm:w-28" style={{ color: 'var(--text-mute)' }}>{item.label}</dt>
            <dd className="flex min-w-0 flex-1 items-center gap-2">
              <code className="mono min-w-0 flex-1 truncate text-[12px]" style={{ color: 'var(--text)' }} title={item.secret && !revealed ? undefined : item.value}>
                {item.secret && !revealed ? '•'.repeat(Math.min(item.value.length, 24)) : item.value}
              </code>
              <CopyButton value={item.value} className="btn btn-ghost shrink-0" title={`Copy ${item.label.toLowerCase()}`} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A short aside in the warning tone: what to know before using what is next to it. */
export function Caution({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex items-start gap-2.5 border px-3 py-2.5 text-[12px] leading-relaxed"
      style={{
        borderColor: 'color-mix(in srgb, var(--amber) 35%, transparent)',
        background: 'color-mix(in srgb, var(--amber) 8%, var(--surface))',
        borderRadius: 'var(--radius-sm)',
        color: 'var(--text-dim)',
      }}
    >
      <span aria-hidden className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--amber)' }} />
      <div>{children}</div>
    </div>
  );
}
