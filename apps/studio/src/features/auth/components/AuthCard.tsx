import type { FormEvent, ReactNode } from 'react';
import Logo from '@/shared/ui/Logo';

/**
 * The frame of every signed-out screen. One column, the form and the mark: a
 * control plane earns trust by looking like one.
 */
export function AuthCard({ title, subtitle, onSubmit, children }: {
  title: string;
  subtitle: ReactNode;
  onSubmit: (event: FormEvent) => void;
  children: ReactNode;
}) {
  return (
    <div className="relative min-h-screen" style={{ background: 'var(--bg)' }}>
      <main className="relative flex min-h-screen flex-col items-center justify-center p-8">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <Logo size={36} />
          <div>
            <p className="display-heading text-[15px]" style={{ color: 'var(--text)' }}>Motherbase</p>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-mute)' }}>
              Postgres, auth, storage, realtime and edge functions behind one console.
            </p>
          </div>
        </div>
        <form onSubmit={onSubmit} className="card rise relative z-10 w-full max-w-sm p-8">
          <h1 className="text-[24px] leading-tight" style={{ fontWeight: 600, letterSpacing: '-0.01em' }}>{title}</h1>
          <p className="mt-2 text-[12px]" style={{ color: 'var(--text-mute)' }}>{subtitle}</p>
          {children}
        </form>
      </main>
    </div>
  );
}
