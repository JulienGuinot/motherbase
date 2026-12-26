import { isUtf8 } from 'buffer';
import { once } from 'events';
import { before, DELETE, GET, PATCH, POST, PUT, route } from 'awilix-express';
import { NextFunction, Request, Response } from 'express';
import { HTTP_ROUTES } from '@motherbase/contracts';
import IContextContainer from '../context/icontext-container';
import * as apiResponse from '../helpers/api-response.helper';
import { edgeOptionalAuthMiddleware } from '../middlewares/auth.middleware';
import { edgeBody } from '../middlewares/edge-body';
import { edgeInvokeGuard } from '../middlewares/edge-invoke-guard';
import { edgeInvokeLimiter } from '../middlewares/rate-limit';
import type { EdgeRequestInit, EdgeResponseSink } from '../services/admin/edge-runtime-contract';

/**
 * Express keeps repeated headers as arrays. The function's Headers takes strings,
 * and joining with a comma is what the Fetch spec does for repeats anyway.
 */
function plainHeaders(headers: Request['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (value === undefined) continue;
    out[name] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

/**
 * The body the function sees, as the sender wrote it.
 *
 * A webhook signature is an HMAC over the raw bytes, and JSON.parse ->
 * JSON.stringify is not byte-stable (key order, whitespace, unicode escapes),
 * so re-serialising the parsed object makes every delivery fail to verify.
 * `edgeBody` keeps the original buffer on `rawBody` for exactly this.
 */
export function edgeRequestBody(req: Request): Pick<EdgeRequestInit, 'body' | 'bodyBase64'> {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!raw?.length) return { body: JSON.stringify(req.body ?? {}) };
  return isUtf8(raw) ? { body: raw.toString('utf8') } : { bodyBase64: raw.toString('base64') };
}

/** Hop-by-hop and length headers belong to this response, not the one the function composed. */
const OWN_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection']);

/** Writes a function's response to the client as it is produced. */
export function responseSink(res: Response): EdgeResponseSink {
  const left = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) left.abort();
  });
  return {
    signal: left.signal,
    head(status, headers) {
      res.status(status);
      const names = new Set<string>();
      for (const [name, value] of headers) {
        const key = name.toLowerCase();
        if (OWN_HEADERS.has(key)) continue;
        // The first one replaces what a middleware set; a repeat (Set-Cookie) adds to it.
        if (names.has(key)) res.append(name, value);
        else res.setHeader(name, value);
        names.add(key);
      }
      res.flushHeaders();
    },
    async write(chunk) {
      if (!res.write(chunk)) await once(res, 'drain', { signal: left.signal });
    },
  };
}

@route(HTTP_ROUTES.edge)
export default class EdgeInvokeController {
  constructor(private di: IContextContainer) {}

  // Every verb the function can see. The handler already forwards `req.method`
  // to the function, so a GET-only webhook receiver or a REST-shaped function
  // works; supabase-js's `functions.invoke(name, { method })` reaches these.
  @GET()
  @POST()
  @PUT()
  @PATCH()
  @DELETE()
  @route('/:route')
  @before([edgeOptionalAuthMiddleware, edgeInvokeLimiter, edgeInvokeGuard, ...edgeBody])
  async invokeByRoute(req: Request, res: Response, next: NextFunction) {
    try {
      // A legacy expression reads its input from `context`, which only a parsed body can fill.
      const context = Buffer.isBuffer(req.body) ? {} : req.body ?? {};
      const result = await this.di.EdgeFunctionService.invokeRoute(req.params.route, context, {
        method: req.method,
        url: `${req.protocol}://${req.get('host') ?? 'localhost'}${req.originalUrl}`,
        headers: plainHeaders(req.headers),
        ...edgeRequestBody(req),
      }, responseSink(res));

      // A function using the `(req) => Response` shape owns its own status,
      // headers and body, already on their way. Wrapping that in the envelope
      // would turn a webhook handler's 400 into a 200 describing one, which the
      // sender reads as success and never retries.
      if (res.headersSent) {
        // The status is gone. Cutting the connection is the only way left to
        // tell the client that the body it has is not all of it.
        if (result.error) return res.destroy();
        return res.end();
      }

      return apiResponse.successResponseWithData(res, 'OK', result);
    } catch (error: unknown) {
      return next(error);
    }
  }
}
