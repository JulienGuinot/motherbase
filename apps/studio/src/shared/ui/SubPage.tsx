import type { ReactNode } from 'react';

// Page shell for a second-level page (one that sits beside a secondary nav).
// Scaled smaller than the top-level PageHeader, and owns the page padding and
// the vertical rhythm between sections so pages don't each invent their own.
//
// `form` caps the width for pages that are a column of settings: past ~900px
// a caption and its control drift too far apart to read as one row. Pages
// with a table (Audit Logs) keep the full width.
export function SubPage({
  title,
  eyebrow,
  description,
  actions,
  width = 'full',
  children,
}: {
  title: ReactNode;
  /** Small label above the title, e.g. the nav group a settings page sits in. */
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  width?: 'full' | 'form';
  children: ReactNode;
}) {
  return (
    // A form page leaves room at the bottom for the floating save bar, so it
    // never covers the last row of a page too short to scroll.
    <div className={`rise mx-auto w-full px-4 py-5 sm:px-6 sm:py-8 ${width === 'form' ? 'max-w-4xl pb-24 sm:pb-24' : ''}`}>
      <header className="flex items-start justify-between gap-4">
        <div>
          {eyebrow && <div className="label mb-1">{eyebrow}</div>}
          <h1 className="text-[18px]" style={{ color: 'var(--text)', fontWeight: 600, letterSpacing: '-0.01em' }}>
            {title}
          </h1>
          {description && (
            <p className="mt-1.5 text-[13px] leading-relaxed" style={{ color: 'var(--text-dim)', maxWidth: '62ch' }}>
              {description}
            </p>
          )}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      <div className="mt-7 space-y-5">{children}</div>
    </div>
  );
}
