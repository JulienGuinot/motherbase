'use client';

import { useCallback, useEffect, useState } from 'react';
import type { MotherbaseClient } from '@motherbase/client';
import { useAuth, useMotherbaseClient } from './context.js';
import { classes, Field, FormShell, Notice, useFormAction } from './shared.js';
import type { AuthClassNames, SubmitEvent } from './shared.js';

const sessionsManagerLabels = {
  title: 'Active sessions',
  description: 'Devices signed in to your account.',
  loading: 'Loading sessions…',
  empty: 'No other sessions.',
  thisDevice: 'This device',
  unknownDevice: 'Unknown device',
  lastSeen: 'Signed in',
  revoke: 'Sign out',
  revokeOthers: 'Sign out all other sessions',
  working: 'Working…',
};

const changePasswordLabels = {
  title: 'Password',
  currentPassword: 'Current password',
  newPassword: 'New password',
  confirmPassword: 'Confirm new password',
  mismatch: 'The new passwords do not match.',
  revokeOthers: 'Sign out my other sessions',
  submit: 'Change password',
  submitting: 'Changing…',
  saved: 'Password changed.',
};

export type SessionsManagerLabels = typeof sessionsManagerLabels;
export type ChangePasswordLabels = typeof changePasswordLabels;

/** A row of `auth.listSessions()`, as far as these components read it. */
export interface SessionRow {
  id: string;
  token: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  createdAt: Date | string;
}

/**
 * "Chrome on macOS" from a user-agent string, or null when neither part is
 * recognisable. Order matters: Edge and Opera also say Chrome, Chrome also says
 * Safari, and iOS also says Mac OS X.
 */
export function describeUserAgent(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const browser =
    /Edg(?:e|A|iOS)?\//.test(userAgent) ? 'Edge'
    : /OPR\/|Opera/.test(userAgent) ? 'Opera'
    : /Firefox\/|FxiOS\//.test(userAgent) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(userAgent) ? 'Chrome'
    : /Safari\//.test(userAgent) ? 'Safari'
    : null;
  const os =
    /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
    : /Android/.test(userAgent) ? 'Android'
    : /Windows/.test(userAgent) ? 'Windows'
    : /Mac OS X|Macintosh/.test(userAgent) ? 'macOS'
    : /CrOS/.test(userAgent) ? 'ChromeOS'
    : /Linux/.test(userAgent) ? 'Linux'
    : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os;
}

/** Better Auth returns `createdAt` as a Date or, over JSON, a string. */
function formatDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

export function SessionsManager({ client: suppliedClient, className, classNames, labels }: {
  client?: MotherbaseClient;
  className?: string;
  classNames?: AuthClassNames;
  labels?: Partial<SessionsManagerLabels>;
}) {
  const client = useMotherbaseClient(suppliedClient);
  const { session } = useAuth();
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const { busy, error, setError, run } = useFormAction();
  const text = { ...sessionsManagerLabels, ...labels };
  const currentToken = session?.accessToken ?? null;

  const load = useCallback(async () => {
    const result = await client.auth.listSessions();
    if (result.error) setError(result.error.message || result.error.statusText);
    else setSessions((result.data ?? []) as SessionRow[]);
    setLoading(false);
  }, [client, setError]);

  useEffect(() => void load(), [load]);

  async function revoke(token: string) {
    if (await run(() => client.auth.revokeSession({ token }))) {
      setSessions(current => current.filter(row => row.token !== token));
    }
  }

  async function revokeOthers() {
    if (await run(() => client.auth.revokeOtherSessions())) {
      setSessions(current => current.filter(row => row.token === currentToken));
    }
  }

  // The current device first, then newest first.
  const ordered = [...sessions].sort((a, b) =>
    Number(b.token === currentToken) - Number(a.token === currentToken)
    || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const others = ordered.filter(row => row.token !== currentToken);

  return <FormShell title={text.title} description={text.description} className={className} classNames={classNames}>
    <Notice error className={classNames?.message}>{error}</Notice>
    {loading ? <p className="mbui-description" role="status">{text.loading}</p> : <ul className="mbui-item-list">
      {ordered.map(row => {
        const current = row.token === currentToken;
        return <li key={row.id}>
          <span>
            {describeUserAgent(row.userAgent) ?? text.unknownDevice}
            {current && <> · <strong>{text.thisDevice}</strong></>}
            <span className="mbui-description"> {[row.ipAddress, `${text.lastSeen} ${formatDate(row.createdAt)}`].filter(Boolean).join(' · ')}</span>
          </span>
          {!current && <button type="button" disabled={busy} onClick={() => void revoke(row.token)}>{text.revoke}</button>}
        </li>;
      })}
    </ul>}
    {!loading && (others.length === 0
      ? <p className="mbui-description">{text.empty}</p>
      : <button type="button" disabled={busy} className={classes('mbui-button mbui-button-secondary', classNames?.secondaryButton)} onClick={() => void revokeOthers()}>{busy ? text.working : text.revokeOthers}</button>)}
  </FormShell>;
}

export function ChangePasswordForm({ client: suppliedClient, className, classNames, onChanged, labels }: {
  client?: MotherbaseClient;
  className?: string;
  classNames?: AuthClassNames;
  onChanged?: () => void;
  labels?: Partial<ChangePasswordLabels>;
}) {
  const client = useMotherbaseClient(suppliedClient);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, run } = useFormAction();
  const text = { ...changePasswordLabels, ...labels };

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    setSaved(false);
    if (newPassword !== confirmPassword) {
      setError(text.mismatch);
      return;
    }
    if (await run(() => client.auth.changePassword({ currentPassword, newPassword, revokeOtherSessions }))) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSaved(true);
      onChanged?.();
    }
  }

  return <FormShell title={text.title} className={className} classNames={classNames}>
    <form onSubmit={event => void submit(event)} className={classes('mbui-form', classNames?.form)}>
      <Field label={text.currentPassword} name="currentPassword" type="password" value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" classNames={classNames} />
      <Field label={text.newPassword} name="newPassword" type="password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" classNames={classNames} />
      <Field label={text.confirmPassword} name="confirmPassword" type="password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" classNames={classNames} />
      <label className={classes('mbui-checkbox', classNames?.field)}>
        <input type="checkbox" checked={revokeOtherSessions} onChange={event => setRevokeOtherSessions(event.target.checked)} />
        <span>{text.revokeOthers}</span>
      </label>
      <Notice error className={classNames?.message}>{error}</Notice>
      <Notice className={classNames?.message}>{saved ? text.saved : null}</Notice>
      <button type="submit" disabled={busy} className={classes('mbui-button mbui-button-primary', classNames?.button)}>{busy ? text.submitting : text.submit}</button>
    </form>
  </FormShell>;
}
