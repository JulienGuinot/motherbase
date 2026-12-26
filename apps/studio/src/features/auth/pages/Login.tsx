'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { AuthCard } from '@/features/auth/components/AuthCard';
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
    <AuthCard
      title={secondFactor ? 'Verify' : 'Sign in'}
      subtitle={secondFactor ? 'Enter the 6-digit code from your authenticator app.' : 'Console access is restricted to admin accounts.'}
      onSubmit={secondFactor ? login.verifySecondFactor : login.submit}
    >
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

      {secondFactor ? (
        <button
          type="button"
          onClick={login.backToCredentials}
          className="mt-3 w-full text-center text-[11px] hover:underline"
          style={{ color: 'var(--text-mute)' }}
        >
          ← Back to sign in
        </button>
      ) : (
        <Link
          href="/forgot-password"
          className="mt-3 block w-full text-center text-[11px] hover:underline"
          style={{ color: 'var(--text-mute)' }}
        >
          Forgot your password?
        </Link>
      )}
    </AuthCard>
  );
}
