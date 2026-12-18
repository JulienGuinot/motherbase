import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { projectPath } from '@/shared/lib/project';

/**
 * One line on a product page for a setting that is edited elsewhere: what it
 * is set to, and a link to the form. Left where the form used to be, so the
 * operator who looks there finds the way instead of nothing.
 */
export function SettingsPointer({ children, href, action }: { children: ReactNode; href: string; action: string }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border hairline px-4 py-2.5 text-[12px]"
      style={{ background: 'var(--surface-2)', color: 'var(--text-mute)' }}
    >
      <span className="min-w-0 flex-1">{children}</span>
      <Link href={projectPath(href)} className="inline-flex shrink-0 items-center gap-1" style={{ color: 'var(--accent)' }}>
        {action} <ArrowUpRight size={12} aria-hidden />
      </Link>
    </div>
  );
}
