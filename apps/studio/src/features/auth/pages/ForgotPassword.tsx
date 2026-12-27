'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { sessionApi } from '@/features/auth/api/session.api';
import { AuthCard } from '@/features/auth/components/AuthCard';
import { Field, LoginNotice } from '@/features/auth/components/LoginFields';
import { getErrorMessage } from '@/shared/lib/errors';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const request = useMutation({ mutationFn: () => sessionApi.forgotPassword(email.trim()) });

  function submit(event: FormEvent) {
    event.preventDefault();
    request.mutate();
  }

  return (
    <AuthCard title="Forgot your password?" subtitle="We email you a link to choose a new one." onSubmit={submit}>
      <div className="mt-7">
        <Field label="Email">
          <input
            className="input"
            type="email"
            autoComplete="username"
            value={email}
            onChange={event => setEmail(event.target.value)}
            placeholder="operator@example.com"
            required
            autoFocus
          />
        </Field>
      </div>
      {request.isSuccess && (
        <LoginNotice tone="green">If this address has an account, a link is on its way. It works for one hour.</LoginNotice>
      )}
      {request.isError && <LoginNotice tone="red">{getErrorMessage(request.error)}</LoginNotice>}
      <button type="submit" disabled={request.isPending || request.isSuccess} className="btn btn-primary mt-6 w-full justify-center py-3">
        {request.isPending ? 'Sending…' : 'Email me a link'}
      </button>
      <Link href="/login" className="mt-3 block w-full text-center text-[11px] hover:underline" style={{ color: 'var(--text-mute)' }}>
        ← Back to sign in
      </Link>
    </AuthCard>
  );
}
