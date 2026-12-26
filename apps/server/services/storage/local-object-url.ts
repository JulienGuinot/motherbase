import { createHmac } from 'node:crypto';
import type { Request, Response } from 'express';
import { FileStatus, type PrismaClient } from '@prisma/client';
import { HTTP_ROUTES } from '@motherbase/contracts';
import { env } from '../../config/env';
import { HttpException } from '../../exceptions/http-exception';
import { sendStorageObject } from '../../helpers/storage-stream.helper';
import { publicBaseUrl } from '../../lib/public-url';
import { safeEqual } from '../../lib/safe-equal';
import { exactSizeStream } from './sized-stream';
import { encodeObjectPath, type IStorageDriver } from './storage.types';

/** Where the API serves the signed URLs of the local driver, which has no server of its own. */
export const LOCAL_OBJECT_PATH = `${HTTP_ROUTES.storageV1}/local`;

interface Grant {
  method: 'GET' | 'PUT';
  bucket: string;
  key: string;
  /** What an upload must weigh. */
  size?: number;
}

function sign({ method, bucket, key, size }: Grant, expiresAt: number): string {
  const signature = createHmac('sha256', env.JWT_SECRET)
    .update(JSON.stringify(['storage-local-v1', method, bucket, key, size ?? null, expiresAt]))
    .digest('base64url');
  return `${expiresAt}.${signature}`;
}

export function localObjectUrl(grant: Grant, expiresInSec: number): string {
  const query = new URLSearchParams({ token: sign(grant, Date.now() + expiresInSec * 1000) });
  if (grant.size !== undefined) query.set('size', String(grant.size));
  return `${publicBaseUrl()}${LOCAL_OBJECT_PATH}/${grant.bucket}/${encodeObjectPath(grant.key)}?${query}`;
}

/** Throws unless the request carries a valid, unexpired signature for exactly what it does. */
function readGrant(req: Request): Grant {
  let segments: string[];
  try {
    segments = req.path.slice(1).split('/').map(decodeURIComponent);
  } catch {
    throw new HttpException('Invalid object path', 400);
  }
  const [bucket, ...rest] = segments;
  const method = req.method === 'PUT' ? 'PUT' : 'GET';
  const grant: Grant = { method, bucket, key: rest.join('/'), size: method === 'PUT' ? Number(req.query.size) : undefined };
  const token = String(req.query.token ?? '');
  const expiresAt = Number(token.split('.')[0]);
  if (!safeEqual(token, sign(grant, expiresAt))) throw new HttpException('Invalid signature', 403);
  if (!(expiresAt > Date.now())) throw new HttpException('This URL has expired', 403);
  return grant;
}

/** Serve a signed URL of the local driver: read an object, or write one that was reserved. */
export async function handleLocalObject(
  req: Request,
  res: Response,
  { driver, prisma }: { driver: IStorageDriver; prisma: Pick<PrismaClient, 'file'> },
): Promise<void> {
  if (!['GET', 'HEAD', 'PUT'].includes(req.method)) throw new HttpException('Method not allowed', 405);
  const { method, bucket, key, size } = readGrant(req);
  const file = await prisma.file.findUnique({ where: { bucket_key: { bucket, key } } });

  if (method === 'PUT') {
    // Once finalized, the object is whatever was declared: the URL cannot change it.
    if (file?.status !== FileStatus.pending) throw new HttpException('This upload is no longer expected', 409);
    const declared = Number(req.headers['content-length'] ?? size);
    if (declared !== size) throw new HttpException(`Expected ${size} bytes, got ${declared}`, 400);
    const body = exactSizeStream(req, size);
    try {
      await driver.put({ bucket, key, body, contentLength: size, visibility: file.visibility });
    } finally {
      body.destroy();
    }
    res.status(200).end();
    return;
  }

  if (file?.status !== FileStatus.ready) throw new HttpException('File not found', 404);
  const object = await driver.getObject(bucket, key);
  await sendStorageObject(res, {
    body: object.body,
    contentLength: object.contentLength,
    mime: file.mime ?? 'application/octet-stream',
    cacheControl: 'private, max-age=0',
  });
}
