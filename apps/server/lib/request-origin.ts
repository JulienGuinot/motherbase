import type { Request } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The origin a browser says a state-changing request comes from, or null when
 * there is none to check: a safe method, or a client that is no browser (curl,
 * the CLI, a server rendering a page). Browsers always say it on a cross-origin
 * write, `null` included, so its absence cannot be arranged by a hostile page.
 */
export function writeOrigin(req: Pick<Request, 'method' | 'headers'>): string | null {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return null;
  const { origin, referer } = req.headers;
  if (origin) return origin;
  if (referer) return URL.canParse(referer) ? new URL(referer).origin : 'null';
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none' ? null : 'null';
}
