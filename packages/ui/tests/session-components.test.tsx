import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createClient, memoryStorage } from '@motherbase/client';
import { ChangePasswordForm, MotherbaseProvider, SecurityPanel, SessionsManager, describeUserAgent } from '../src/index.js';

afterEach(cleanup);

const user = { id: 'u1', email: 'ada@example.com', name: 'Ada' };
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function signedInClient(routes: Record<string, (init: RequestInit) => { body: unknown; status?: number }>) {
  const calls: { path: string; body: unknown }[] = [];
  const fetchSpy = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const route = { '/api/auth/sign-in/email': () => ({ body: { token: 'tok-here', user } }), ...routes }[path];
    if (!route) throw new Error(`Unexpected request: ${url}`);
    const result = route(init);
    return new Response(JSON.stringify(result.body), { status: result.status ?? 200 });
  });
  const client = createClient('https://api.example.com', undefined, { storage: memoryStorage(), fetch: fetchSpy as unknown as typeof fetch });
  return { client, calls };
}

describe('describeUserAgent', () => {
  it('names the browser and OS, not the tokens every browser copies', () => {
    expect(describeUserAgent(CHROME_MAC)).toBe('Chrome on macOS');
    expect(describeUserAgent(SAFARI_IPHONE)).toBe('Safari on iOS');
    expect(describeUserAgent(`${CHROME_MAC} Edg/131.0`)).toBe('Edge on macOS');
    expect(describeUserAgent('curl/8.0')).toBeNull();
    expect(describeUserAgent(null)).toBeNull();
  });
});

describe('SessionsManager', () => {
  it('marks this device, and revokes another session by its token', async () => {
    const { client, calls } = signedInClient({
      '/api/auth/list-sessions': () => ({ body: [
        { id: 's1', token: 'tok-here', userAgent: CHROME_MAC, createdAt: '2026-12-01T10:00:00.000Z' },
        { id: 's2', token: 'tok-phone', userAgent: SAFARI_IPHONE, createdAt: '2026-12-02T10:00:00.000Z' },
      ] }),
      '/api/auth/revoke-session': () => ({ body: { status: true } }),
    });
    await client.auth.signIn.email({ email: user.email, password: 'pw' });
    render(<MotherbaseProvider client={client}><SessionsManager /></MotherbaseProvider>);

    expect(await screen.findByText('This device')).toBeTruthy();
    // Only the other session can be signed out from here.
    const revoke = screen.getAllByRole('button', { name: 'Sign out' });
    expect(revoke).toHaveLength(1);
    fireEvent.click(revoke[0]);

    await waitFor(() => expect(screen.queryByText(/Safari on iOS/)).toBeNull());
    expect(calls.find(call => call.path === '/api/auth/revoke-session')?.body).toEqual({ token: 'tok-phone' });
  });
});

describe('ChangePasswordForm', () => {
  it('refuses mismatched passwords before sending anything', async () => {
    const { client, calls } = signedInClient({});
    render(<ChangePasswordForm client={client} />);
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'old' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-one' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'new-two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The new passwords do not match.')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('sends the change and, by default, signs the other sessions out', async () => {
    const onChanged = vi.fn();
    const { client, calls } = signedInClient({ '/api/auth/change-password': () => ({ body: { token: null, user } }) });
    render(<ChangePasswordForm client={client} onChanged={onChanged} />);
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'old' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-one' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'new-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('Password changed.')).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)).toEqual({ path: '/api/auth/change-password', body: { currentPassword: 'old', newPassword: 'new-one', revokeOtherSessions: true } });
  });
});

describe('SecurityPanel', () => {
  it('hands each section to renderSection with its kind', async () => {
    const { client } = signedInClient({
      '/api/auth/passkey/list-user-passkeys': () => ({ body: [] }),
    });
    render(<MotherbaseProvider client={client} initialUser={null}>
      <SecurityPanel mfa={false} password renderSection={(kind, node) => <section data-testid={`section-${kind}`}>{node}</section>} />
    </MotherbaseProvider>);
    expect(screen.getByTestId('section-password')).toBeTruthy();
    expect(screen.getByTestId('section-passkeys')).toBeTruthy();
    expect(screen.queryByTestId('section-mfa')).toBeNull();
    await screen.findByText('No passkeys yet.');
  });
});
