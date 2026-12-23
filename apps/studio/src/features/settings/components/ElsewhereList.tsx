import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { projectPath } from '@/shared/lib/project';
import { Section } from '@/shared/ui/Section';

export interface ElsewhereLink {
  label: string;
  /** Where it lives, e.g. "Authentication › Rate Limits". */
  where: string;
  /** Project-relative path, as `settingsPath` returns. */
  href: string;
  /** The current value, when it helps to see it without leaving. */
  value?: ReactNode;
}

/**
 * Settings that bear on this page but are edited on another one, one line
 * each. A setting has one home; this is how the pages around it point there
 * instead of growing a second copy of the form.
 */
export function ElsewhereList({ title = 'Configured elsewhere', links }: { title?: string; links: ElsewhereLink[] }) {
  return (
    <Section title={title} flush>
      <ul>
        {links.map(link => (
          <li key={link.href} className="border-t hairline first:border-t-0">
            <Link
              href={projectPath(link.href)}
              className="nav-item flex items-center gap-3 px-5 py-2.5 text-[13px]"
              style={{ color: 'var(--text)' }}
            >
              <span className="min-w-0 flex-1 truncate">
                {link.label}
                <span style={{ color: 'var(--text-mute)' }}> · {link.where}</span>
              </span>
              {link.value != null && <span className="shrink-0 text-[12px]" style={{ color: 'var(--text-mute)' }}>{link.value}</span>}
              <ChevronRight size={14} aria-hidden className="shrink-0" style={{ color: 'var(--text-mute)' }} />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
