import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
});

async function load() {
  vi.resetModules();
  return (await import('./auth')).auth;
}

describe('auth', () => {
  beforeEach(() => store.clear());

  it('erases the tokens an earlier release stored, and keeps the operator signed in', async () => {
    store.set('console.accessToken', 'secret');
    store.set('console.refreshToken', 'secret');
    const auth = await load();
    expect(auth.isAuthed()).toBe(true);
    expect([...store.values()]).not.toContain('secret');
    expect((await load()).isAuthed()).toBe(true);
  });

  it('remembers the sign-in and its end across reloads, with nothing secret', async () => {
    (await load()).signedIn({ mustChangePassword: true });
    expect(Object.fromEntries(store)).toEqual({ 'console.signedIn': 'true', 'console.mustChangePassword': 'true' });

    (await load()).clear('expired');
    const auth = await load();
    expect(auth.isAuthed()).toBe(false);
    expect(auth.takeSignOutReason()).toBe('expired');
    expect(auth.takeSignOutReason()).toBeNull();
  });
});
