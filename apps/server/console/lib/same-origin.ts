import type { Request } from 'express';
import { writeOrigin } from '../../lib/request-origin';

/** Every host a proxy chain may have written in a Host or X-Forwarded-Host header. */
export function headerHosts(value: string | string[] | undefined): string[] {
  const raw = Array.isArray(value) ? value.join(',') : value;
  return String(raw ?? '')
    .split(',')
    .map(v => v.trim().toLowerCase())
    .filter(Boolean);
}

/** Whether `origin` is the host this request was sent to. */
export function isOwnOrigin(req: Pick<Request, 'headers'>, origin: string): boolean {
  if (!URL.canParse(origin)) return false;
  const host = new URL(origin).host.toLowerCase();
  return [...headerHosts(req.headers.host), ...headerHosts(req.headers['x-forwarded-host'])].includes(host);
}

/**
 * Whether another site is making this write with the operator's cookie (CSRF).
 * SameSite=Lax is not enough: every project lives on a sibling subdomain of
 * the console, which a browser counts as the same site. The CLI, which sends a
 * bearer, is not concerned: a page cannot add that header without a preflight.
 */
export function isForgedWrite(req: Request, trustedOrigins: readonly string[]): boolean {
  if (!req.headers.cookie || req.headers.authorization) return false;
  const origin = writeOrigin(req);
  return origin !== null && !isOwnOrigin(req, origin) && !trustedOrigins.includes(origin);
}
