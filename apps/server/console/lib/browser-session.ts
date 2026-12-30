import type { IncomingHttpHeaders } from 'http';

/**
 * A browser is signed in by its HttpOnly cookie, so the session token has no
 * reason to reach a page, where any injected script could read it and use it
 * from elsewhere. Browsers set `Sec-Fetch-Site` themselves and no page can
 * remove it; the CLI does not send it, and needs the token.
 */
export function isBrowserRequest(headers: IncomingHttpHeaders | Headers): boolean {
  return headers instanceof Headers ? headers.has('sec-fetch-site') : headers['sec-fetch-site'] !== undefined;
}

/** Drop `token` wherever Better Auth puts a session: the body itself, `session`, or a list of sessions. */
function redact(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(redact);
  if (!body || typeof body !== 'object') return body;
  const { token: _token, ...rest } = body as Record<string, unknown>;
  return 'session' in rest ? { ...rest, session: redact(rest.session) } : rest;
}

/** A Better Auth response as a browser may read it. The cookies are untouched. */
export async function withoutSessionToken(request: Request, response: Response): Promise<Response> {
  if (!isBrowserRequest(request.headers)) return response;
  const headers = new Headers(response.headers);
  headers.delete('set-auth-token');
  const init = { status: response.status, statusText: response.statusText, headers };
  if (!headers.get('content-type')?.includes('application/json')) return new Response(response.body, init);
  headers.delete('content-length');
  const text = await response.text();
  return new Response(text ? JSON.stringify(redact(JSON.parse(text))) : null, init);
}
