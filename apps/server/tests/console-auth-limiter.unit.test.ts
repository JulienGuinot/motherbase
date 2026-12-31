import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { createAuthLimiter } from '../console/http-hardening';

afterEach(() => vi.unstubAllEnvs());

it('still signs out once the login attempts are spent', async () => {
  vi.stubEnv('CONSOLE_RATE_LIMIT_AUTH_MAX', '1');
  const app = express().use('/api/auth', createAuthLimiter(), (_req, res) => void res.sendStatus(200));
  const server = app.listen(0);
  const post = async (path: string) =>
    (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth${path}`, { method: 'POST' })).status;
  try {
    expect(await post('/sign-in/email')).toBe(200);
    expect(await post('/sign-in/email')).toBe(429);
    expect(await post('/sign-out')).toBe(200);
  } finally {
    server.close();
  }
});
