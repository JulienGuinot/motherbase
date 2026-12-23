import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env';
import { logBuffer } from '../models';
import { writeOrigin } from '../lib/request-origin';
import { resolveCorsCredentials, resolveCorsOrigin, type ServerCorsSettings } from './cors.middleware';

/**
 * Whether a write from `origin` may be made with the user's cookies: from the
 * API's own origin, or from one the CORS settings allow with credentials. The
 * allow-all setting only counts outside production, as in buildCorsOptions.
 */
export function cookieOriginAllowed(origin: string, host: string | undefined, settings: ServerCorsSettings): boolean {
  if (URL.canParse(origin) && new URL(origin).host === host?.toLowerCase()) return true;
  if (!resolveCorsCredentials(settings.credentials)) return false;
  const allowed = resolveCorsOrigin(origin, settings.origins);
  return allowed !== false && !(allowed === true && env.NODE_ENV === 'production');
}

/**
 * Takes the cookies off a write that another site made with them (CSRF), so it
 * can never act as the signed-in user.
 *
 * The cookie is SameSite=None so that an app on its own domain can use it,
 * which also lets any page submit a form here with it. CORS does not stop
 * that: a form needs no preflight, and CORS only hides the response.
 *
 * A caller that names itself in a header is let through. No page can add one
 * without a preflight, which the CORS settings already answered.
 */
export function createCookieOriginGuard(loadSettings: () => Promise<ServerCorsSettings>): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.headers.cookie || req.headers.authorization || req.headers.apikey) return next();
    const origin = writeOrigin(req);
    if (origin === null) return next();

    const settings = await loadSettings().catch(() => ({ origins: env.CORS_ORIGINS, credentials: true }));
    if (cookieOriginAllowed(origin, req.headers.host, settings)) return next();

    logBuffer.push({ level: 'warn', source: 'cors', message: `IGNORED cookies on ${req.method} ${req.path} from origin="${origin}"` });
    // The request goes on without them, as the signed-out visitor it can only
    // be trusted to be: a public edge function still receives the form a
    // payment provider posts back from the user's browser.
    delete req.headers.cookie;
    return next();
  };
}
