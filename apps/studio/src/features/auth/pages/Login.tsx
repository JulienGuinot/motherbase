'use client';

import { ArrowRight } from 'lucide-react';
import Logo from '@/shared/ui/Logo';
import { useLogin } from '@/features/auth/hooks/useLogin';
import { CredentialFields, LoginNotice, SecondFactorField } from '@/features/auth/components/LoginFields';

export default function Login() {
  const login = useLogin();
  const { needsSecondFactor: secondFactor } = login;

  const submitLabel = login.loading
    ? secondFactor
      ? 'Verifying…'
      : 'Signing in…'
    : secondFactor
      ? 'Verify code'
      : 'Enter console';

  return (
    // One column, the form and the mark. The half-screen illustration beside it
    // was the first thing an operator saw on the screen that asks for their
    // credentials; a control plane earns trust by looking like one.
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
        <form
          onSubmit={secondFactor ? login.verifySecondFactor : login.submit}
          className="card rise relative z-10 w-full max-w-sm p-8"
        >
          <h1 className="text-[24px] leading-tight" style={{ fontWeight: 600, letterSpacing: '-0.01em' }}>
            {secondFactor ? 'Verify' : 'Sign in'}
          </h1>

          <p className="mt-2 text-[12px]" style={{ color: 'var(--text-mute)' }}>
            {secondFactor ? (
              'Enter the 6-digit code from your authenticator app.'
            ) : (
              <>
                Console access is restricted to admin accounts.
              </>
            )}
          </p>

          {secondFactor ? (
            <SecondFactorField code={login.code} onCode={login.setCode} />
          ) : (
            <CredentialFields
              email={login.email}
              password={login.password}
              onEmail={login.setEmail}
              onPassword={login.setPassword}
            />
          )}

          {login.expired && !login.error && (
            <LoginNotice tone="amber">
              Your session expired and you were signed out. Sign in again to continue.
            </LoginNotice>
          )}

          {login.error && <LoginNotice tone="red">{login.error}</LoginNotice>}

          <button type="submit" disabled={login.loading} className="btn btn-primary mt-6 w-full justify-center py-3">
            {login.loading ? (
              submitLabel
            ) : (
              <>
                {submitLabel} <ArrowRight size={14} />
              </>
            )}
          </button>

          {secondFactor && (
            <button
              type="button"
              onClick={login.backToCredentials}
              className="mt-3 w-full text-center text-[11px] hover:underline"
              style={{ color: 'var(--text-mute)' }}
            >
              ← Back to sign in
            </button>
          )}
        </form>
      </main>
    </div>
  );
}
