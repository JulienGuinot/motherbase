import type { IncomingMessage, ServerResponse } from 'http';
import express, { type Request } from 'express';
import { env } from '../config/env';

/**
 * Reads the body of an edge invocation, whatever its type: the function gets the
 * bytes the caller sent. It runs after the invoke guard rather than with the
 * application's parsers, so a refused caller never gets a large body read.
 *
 * `verify` keeps those bytes. A webhook signature is an HMAC over them, and a
 * parsed object cannot be turned back into them.
 */
const options = {
  limit: env.MAX_UPLOAD_BYTES,
  verify: (req: IncomingMessage, _res: ServerResponse, bytes: Buffer) => {
    (req as Request & { rawBody?: Buffer }).rawBody = bytes;
  },
};

export const edgeBody = [
  express.json(options),
  express.urlencoded({ ...options, extended: true }),
  express.raw({ ...options, type: () => true }),
];
