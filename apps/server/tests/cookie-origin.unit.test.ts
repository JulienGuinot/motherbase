import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createCookieOriginGuard } from '../middlewares/cookie-origin.middleware';

function appWith(settings: { origins: string; credentials: boolean }) {
  const app = express();
  app.use(createCookieOriginGuard(async () => settings));
  app.use(cookieParser());
  app.use((req, res) => res.json({ session: req.cookies.session ?? null }));
  return app;
}

const app = appWith({ origins: 'https://app.example', credentials: true });
const send = async (headers: Record<string, string>, target = app, method: 'post' | 'get' = 'post') =>
  (await request(target)[method]('/rest/v1/todos').set({ Host: 'api.example', Cookie: 'session=s1', ...headers })).body.session;

describe('cookies on a write from another site', () => {
  it('are dropped when the origin is not one the CORS settings allow', async () => {
    expect(await send({ Origin: 'https://evil.example' })).toBeNull();
    expect(await send({ Origin: 'null' })).toBeNull();
    expect(await send({ Referer: 'https://evil.example/form' })).toBeNull();
    expect(await send({ 'Sec-Fetch-Site': 'cross-site' })).toBeNull();
  });

  it('are kept for an allowed origin, the API itself, and a server', async () => {
    expect(await send({ Origin: 'https://app.example' })).toBe('s1');
    expect(await send({ Referer: 'https://app.example/page' })).toBe('s1');
    expect(await send({ Origin: 'https://api.example' })).toBe('s1');
    expect(await send({})).toBe('s1');
  });

  it('are kept on a read, which CORS already keeps from the other site', async () => {
    expect(await send({ Origin: 'https://evil.example' }, app, 'get')).toBe('s1');
  });

  it('are dropped for an allowed origin when the settings refuse credentials', async () => {
    const target = appWith({ origins: 'https://app.example', credentials: false });
    expect(await send({ Origin: 'https://app.example' }, target)).toBeNull();
  });
});
