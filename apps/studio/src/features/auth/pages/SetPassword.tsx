'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { sessionApi } from '@/features/auth/api/session.api';
import { AuthCard } from '@/features/auth/components/AuthCard';
import { Field, LoginNotice } from '@/features/auth/components/LoginFields';
import { auth } from '@/shared/lib/auth';
import { getErrorMessage } from '@/shared/lib/errors';

const MIN_PASSWORD_LENGTH = 8;

/** Where an emailed link lands, for an invitation as for a forgotten password. */
export default function SetPassword() {
  // The token travels in the fragment, which no server or referrer ever sees.
  const [token] = useState(() => window.location.hash.slice(1));
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const mismatch = confirmation.length > 0 && confirmation !== password;

  const save = useMutation({
    mutationFn: () => sessionApi.setPassword(token, password),
    // Every session of the account was just closed, this browser's included.
    onSuccess: () => auth.clear(),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  if (save.isSuccess) {
    return (
      <AuthCard title="Password saved" subtitle={`You can now sign in as ${save.data.email}.`} onSubmit={event => event.preventDefault()}>
        <Link href="/login" className="btn btn-primary mt-6 w-full justify-center py-3">Sign in</Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose your password" subtitle="It opens this Motherbase Console." onSubmit={submit}>
      <div className="mt-7 space-y-4">
        <Field label={`Password (at least ${MIN_PASSWORD_LENGTH} characters)`}>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={event => setPassword(event.target.value)}
            aria-label="Password"
            required
            autoFocus
          />
        </Field>
        <Field label="Confirm password">
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={confirmation}
            onChange={event => setConfirmation(event.target.value)}
            aria-label="Confirm password"
            required
          />
        </Field>
      </div>
      {!token && <LoginNotice tone="red">This link is incomplete. Open it again from the email.</LoginNotice>}
      {mismatch && <LoginNotice tone="amber">Passwords do not match.</LoginNotice>}
      {save.isError && <LoginNotice tone="red">{getErrorMessage(save.error)}</LoginNotice>}
      <button
        type="submit"
        disabled={!token || password.length < MIN_PASSWORD_LENGTH || confirmation !== password || save.isPending}
        className="btn btn-primary mt-6 w-full justify-center py-3"
      >
        {save.isPending ? 'Saving…' : 'Save password'}
      </button>
    </AuthCard>
  );
}
