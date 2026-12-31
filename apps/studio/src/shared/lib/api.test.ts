import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { auth } from './auth';
import { api, withProjectPrefix } from './api';
import { project } from './project';

describe('withProjectPrefix', () => {
  afterEach(() => project.set(null));

  it('scopes admin and rest paths to the selected project', () => {
    project.set('p1');
    expect(withProjectPrefix('/admin/ai/chat')).toBe('/projects/p1/admin/ai/chat');
    expect(withProjectPrefix('/rest/v1/todos')).toBe('/projects/p1/rest/v1/todos');
  });

  it('leaves platform paths and already-scoped paths alone', () => {
    project.set('p1');
    expect(withProjectPrefix('/platform/me')).toBe('/platform/me');
    expect(withProjectPrefix('/projects/p1/admin/session')).toBe('/projects/p1/admin/session');
  });

  it('is a no-op with no project selected', () => {
    expect(withProjectPrefix('/admin/ai/chat')).toBe('/admin/ai/chat');
  });
});

/** Answer the next requests without a network, as the server would. */
function answer(status: number, client = api) {
  const send = vi.fn(async (config: InternalAxiosRequestConfig) => {
    const response = { data: {}, status, statusText: '', headers: {}, config };
    if (status >= 400) throw new AxiosError('refused', undefined, config, null, response);
    return response;
  });
  client.defaults.adapter = send;
  return send;
}

it('drops legacy browser tokens and requests a new login when the old cookie is refused', async () => {
  localStorage.setItem('console.accessToken', 'legacy');
  localStorage.setItem('console.refreshToken', 'legacy');
  vi.resetModules();
  const { auth: upgraded } = await import('./auth');
  const { api: client } = await import('./api');
  const send = answer(401, client);
  expect(localStorage.getItem('console.accessToken')).toBeNull();
  expect(localStorage.getItem('console.refreshToken')).toBeNull();
  expect(upgraded.isAuthed()).toBe(true);
  await expect(client.get('/platform/me')).rejects.toThrow();
  expect(send.mock.calls[0][0].headers.has('Authorization')).toBe(false);
  expect(upgraded.isAuthed()).toBe(false);
  expect(upgraded.takeSignOutReason()).toBe('expired');
});

describe('session', () => {
  beforeEach(() => auth.signedIn({ mustChangePassword: false }));
  afterEach(() => auth.clear());

  it('sends no token: the browser attaches the HttpOnly cookie', async () => {
    const send = answer(200);
    await api.get('/platform/me');
    expect(send.mock.calls[0][0].headers.has('Authorization')).toBe(false);
  });

  it('signs out and records the reason when the server refuses the session', async () => {
    answer(401);
    await expect(api.get('/platform/me')).rejects.toThrow();
    expect(auth.isAuthed()).toBe(false);
  });

  it("stays signed in when it is a project's API that refuses", async () => {
    answer(401);
    await expect(api.get('/projects/p1/admin/session')).rejects.toThrow();
    expect(auth.isAuthed()).toBe(true);
  });
});
