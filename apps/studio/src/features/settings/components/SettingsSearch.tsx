'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { searchSettings, type SettingsEntry } from '@/features/settings/lib/settings-index';
import { projectPath } from '@/shared/lib/project';

function hrefOf(entry: SettingsEntry): string {
  return entry.scope === 'org' ? entry.href : projectPath(entry.href);
}

/**
 * The search at the top of the Project Settings panel. It covers every
 * setting, including the ones that live on a product's page, and its results
 * take the place of the panel's entries while there is a query. `/` focuses it.
 */
export function SettingsSearch({ query, onQueryChange }: { query: string; onQueryChange: (query: string) => void }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(0);
  const results = searchSettings(query);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pick = (entry: SettingsEntry) => {
    onQueryChange('');
    router.push(hrefOf(entry));
  };

  return (
    <div>
      <div className="relative">
        <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-mute)' }} />
        <input
          ref={input}
          type="search"
          value={query}
          onChange={e => {
            onQueryChange(e.target.value);
            setActive(0);
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              onQueryChange('');
              input.current?.blur();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive(i => Math.min(i + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive(i => Math.max(i - 1, 0));
            } else if (e.key === 'Enter' && results[active]) {
              e.preventDefault();
              pick(results[active]);
            }
          }}
          placeholder="Search settings"
          aria-label="Search settings"
          aria-controls="settings-search-results"
          className="input text-[12px]"
          // Inline: the unlayered `.input` padding outranks a utility class.
          style={{ paddingLeft: '2rem', paddingRight: '1.75rem' }}
        />
        {!query && (
          <kbd
            aria-hidden
            className="mono pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border hairline px-1 text-[10px]"
            style={{ color: 'var(--text-mute)' }}
          >
            /
          </kbd>
        )}
      </div>

      {query.trim() && (
        <ul id="settings-search-results" role="listbox" aria-label="Matching settings" className="mt-2 space-y-0.5">
          {results.length === 0 && (
            <li className="px-2.5 py-2 text-[12px]" style={{ color: 'var(--text-mute)' }}>No setting matches “{query.trim()}”.</li>
          )}
          {results.map((entry, i) => (
            <li key={`${entry.href}:${entry.label}`} role="option" aria-selected={i === active}>
              <Link
                href={hrefOf(entry)}
                onClick={() => onQueryChange('')}
                onMouseEnter={() => setActive(i)}
                data-active={i === active}
                className="nav-item block rounded-md px-2.5 py-1.5"
              >
                <span className="block truncate text-[13px]" style={{ color: 'var(--text)' }}>{entry.label}</span>
                <span className="block truncate text-[11px]" style={{ color: 'var(--text-mute)' }}>{entry.where}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
