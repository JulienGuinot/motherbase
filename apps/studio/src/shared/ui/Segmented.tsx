'use client';

import { useId, type ReactNode } from 'react';

export type SegmentedOption<T extends string> = { value: T; label: ReactNode };

/**
 * A small set of mutually exclusive options shown side by side: a sort order,
 * a connection mode. For switching whole views, use `Tabs`.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** Visible label before the options; it also names the group. */
  label: ReactNode;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-mute)' }}>
      <span id={labelId}>{label}</span>
      <div className="inline-flex rounded-md border hairline p-0.5" role="group" aria-labelledby={labelId}>
        {options.map(option => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className="rounded px-2 py-0.5 text-[12px]"
              style={{
                background: active ? 'var(--surface-2)' : 'transparent',
                color: active ? 'var(--text)' : 'var(--text-mute)',
                fontWeight: active ? 600 : 400,
              }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
