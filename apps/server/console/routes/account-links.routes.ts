import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { LogBuffer } from '../../lib/log-buffer';
import { errorMessage } from '../../lib/errors';
import { MIN_PASSWORD } from '../constants';
import { sendServiceError } from '../helpers/http-error';
import { fail, ok } from '../helpers/respond';
import type { AccountLinksService } from '../services/account-links.service';
import type { AuditStore } from '../services/audit.service';
import type { PlatformUsersService, User } from '../services/users.service';

interface Deps {
  accountLinks: AccountLinksService;
  users: PlatformUsersService;
  limiter: RequestHandler;
  audit: AuditStore;
  logs: LogBuffer;
}

function recordReset({ audit, logs }: Deps, req: Request, user: User | undefined): void {
  try {
    audit.append({
      actorId: user?.id ?? 'unknown',
      actorEmail: user?.email ?? 'unknown',
      actorRole: user?.role ?? 'unknown',
      ip: typeof req.ip === 'string' ? req.ip : 'unknown',
      action: 'auth.password.set',
      target: `account:${user?.email ?? 'unknown'}`,
      success: Boolean(user),
      detail: {},
    });
  } catch (error: unknown) {
    logs.push({ level: 'error', source: 'audit', message: `password audit failed: ${errorMessage(error)}` });
  }
}

/** Choosing a password from an emailed link. No session: that is the point. */
export function accountLinksRouter(deps: Deps): Router {
  const r = Router();

  r.post('/password/forgot', deps.limiter, async (req: Request, res: Response) => {
    try {
      await deps.accountLinks.requestReset(String(req.body?.email ?? ''));
      return ok(res, { sent: true });
    } catch (error: unknown) {
      return sendServiceError(res, deps.logs, 'password reset request failed', error);
    }
  });

  r.post('/password/reset', deps.limiter, async (req: Request, res: Response) => {
    const { token, password } = req.body ?? {};
    if (typeof token !== 'string' || !token) return fail(res, 400, 'token is required');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
      return fail(res, 400, `password must be at least ${MIN_PASSWORD} characters`);
    }
    try {
      const user = await deps.users.redeemPasswordToken(token, password);
      recordReset(deps, req, user);
      if (!user) return fail(res, 400, 'This link has expired or was already used. Ask for a new one.');
      return ok(res, { email: user.email });
    } catch (error: unknown) {
      return sendServiceError(res, deps.logs, 'password reset failed', error);
    }
  });

  return r;
}
