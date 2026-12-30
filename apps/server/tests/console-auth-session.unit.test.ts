import { describe, it, expect, vi } from 'vitest';
import { coerceRole, requireSession } from '../console/auth/session';

function res() {
  const r: any = {};
  r.status = vi.fn(() => r);
  r.json = vi.fn(() => r);
  r.append = vi.fn(() => r);
  return r;
}

/** What Better Auth answers with `returnHeaders`: the session and the cookies it set. */
function answers(session: unknown, headers = new Headers()) {
  return async () => ({ response: session, headers });
}

describe('requireSession', () => {
  it('falls back unknown roles to read-only', () => {
    expect(coerceRole('unexpected-role')).toBe('read_only');
  });

  it('401s when there is no session', async () => {
    const auth: any = { api: { getSession: vi.fn(answers(null)) } };
    const mw = requireSession(auth, async () => []);
    const r = res(); const next = vi.fn();
    await mw({ headers: {} } as any, r, next);
    expect(r.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('attaches SessionUser with role and derived projects', async () => {
    const auth: any = { api: { getSession: vi.fn(answers({ user: { id: 'u1', email: 'a@b.c', role: 'admin' } })) } };
    const mw = requireSession(auth, async (id) => (id === 'u1' ? ['proj-a'] : []));
    const req: any = { headers: {} }; const r = res(); const next = vi.fn();
    await mw(req, r, next);
    expect(next).toHaveBeenCalled();
    expect(req.user).toEqual({
      id: 'u1',
      email: 'a@b.c',
      role: 'admin',
      projects: ['proj-a'],
      mustChangePassword: false,
    });
  });

  it('hands the renewed cookie to the browser when Better Auth extends the session', async () => {
    const renewed = new Headers([['set-cookie', 'console.session_token=t; HttpOnly'], ['set-cookie', 'b=2']]);
    const auth: any = { api: { getSession: answers({ user: { id: 'u1' }, session: { id: 's1' } }, renewed) } };
    const req: any = { headers: {} }; const r = res();
    await requireSession(auth, async () => [])(req, r, vi.fn());
    expect(r.append.mock.calls).toEqual([['Set-Cookie', 'console.session_token=t; HttpOnly'], ['Set-Cookie', 'b=2']]);
    expect(req.user.sessionId).toBe('s1');
  });

  it('blocks business routes before loading projects when password rotation is required', async () => {
    const auth: any = {
      api: {
        getSession: vi.fn(answers({
          user: { id: 'u-rotation', email: 'rotate@x.z', role: 'owner', mustChangePassword: true },
        })),
      },
    };
    const projectsOf = vi.fn(async () => ['secret-project']);
    const mw = requireSession(auth, projectsOf);
    const req: any = { headers: {}, originalUrl: '/api/platform/projects' };
    const r = res();
    const next = vi.fn();

    await mw(req, r, next);

    expect(r.status).toHaveBeenCalledWith(403);
    expect(projectsOf).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
    expect(next).not.toHaveBeenCalled();
  });

  it('allows the password endpoint without loading project memberships', async () => {
    const auth: any = {
      api: {
        getSession: vi.fn(answers({
          user: { id: 'u-rotation', email: 'rotate@x.z', role: 'owner', mustChangePassword: true },
        })),
      },
    };
    const projectsOf = vi.fn(async () => ['secret-project']);
    const mw = requireSession(auth, projectsOf);
    const req: any = { headers: {}, originalUrl: '/api/platform/account/password' };
    const r = res();
    const next = vi.fn();

    await mw(req, r, next);

    expect(req.user.projects).toEqual([]);
    expect(req.user.mustChangePassword).toBe(true);
    expect(projectsOf).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });

  it('defaults an absent role to read-only', async () => {
    const auth: any = { api: { getSession: vi.fn(answers({ user: { id: 'u2', email: 'x@y.z' } })) } };
    const mw = requireSession(auth, async () => []);
    const req: any = { headers: {} }; const r = res(); const next = vi.fn();
    await mw(req, r, next);
    expect(req.user.role).toBe('read_only');
  });

  it('401s a disabled user even with a valid session', async () => {
    const auth: any = { api: { getSession: vi.fn(answers({ user: { id: 'u3', email: 'd@x.z', role: 'member', disabled: true } })) } };
    const mw = requireSession(auth, async () => []);
    const req: any = { headers: {} }; const r = res(); const next = vi.fn();
    await mw(req, r, next);
    expect(r.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  describe('a write made with the session cookie', () => {
    const auth: any = { api: { getSession: answers({ user: { id: 'u1', email: 'a@b.c', role: 'owner' } }) } };
    const mw = requireSession(auth, async () => [], ['https://studio.example']);
    const send = async (headers: Record<string, string>, method = 'POST') => {
      const r = res(); const next = vi.fn();
      await mw({ method, headers: { host: 'console.example', cookie: 's=1', ...headers } } as any, r, next);
      return next.mock.calls.length ? 'accepted' : r.status.mock.calls[0][0];
    };

    it('is refused from any other site, sibling subdomains included', async () => {
      expect(await send({ origin: 'https://evil.example' })).toBe(403);
      expect(await send({ origin: 'https://app.console.example' })).toBe(403);
      expect(await send({ origin: 'null' })).toBe(403);
      expect(await send({ referer: 'https://evil.example/page' })).toBe(403);
      expect(await send({ 'sec-fetch-site': 'same-site' })).toBe(403);
    });

    it('is accepted from the console itself, a trusted origin, and a client that is no browser', async () => {
      expect(await send({ origin: 'https://console.example' })).toBe('accepted');
      expect(await send({ origin: 'https://studio.example' })).toBe('accepted');
      expect(await send({})).toBe('accepted');
      expect(await send({ origin: 'https://evil.example', authorization: 'Bearer t' })).toBe('accepted');
      expect(await send({ origin: 'https://evil.example' }, 'GET')).toBe('accepted');
    });
  });
});
