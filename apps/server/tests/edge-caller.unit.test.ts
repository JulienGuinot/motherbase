import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { edgeCallerFor } from '../controllers/edge-invoke.controller';

// A function used to get the raw headers and nothing else, so it had to call
// the project API back with the forwarded Authorization to learn who called.
// The caller is now resolved the way REST resolves it.

function request(fields: Record<string, unknown>, headers: Record<string, string> = {}): Request {
  return { headers, ...fields } as unknown as Request;
}
const noKey = async () => null;

describe('edgeCallerFor', () => {
  it('is anon with nobody signed in', async () => {
    expect(await edgeCallerFor(request({}), noKey)).toEqual({ role: 'anon', user: null });
  });

  it('carries the signed-in user, never extra columns of the row', async () => {
    const req = request({ user: { id: 'u1', email: 'ada@example.com', role: 'user', isAnonymous: false, passwordHash: 'x' } });
    expect(await edgeCallerFor(req, noKey)).toEqual({
      role: 'authenticated',
      user: { id: 'u1', email: 'ada@example.com', role: 'user', isAnonymous: false },
    });
  });

  it('is service_role for a secret key, resolved here since no middleware kept it', async () => {
    const req = request({}, { apikey: 'mb_secret_abc' });
    const caller = await edgeCallerFor(req, async token => (token === 'mb_secret_abc' ? { type: 'secret' } as Request['apiKey'] : null));
    expect(caller).toEqual({ role: 'service_role', user: null });
  });

  it('stays anon for a publishable key', async () => {
    const req = request({}, { apikey: 'mb_publishable_abc' });
    expect(await edgeCallerFor(req, async () => ({ type: 'publishable' }) as Request['apiKey'])).toEqual({ role: 'anon', user: null });
  });
});
