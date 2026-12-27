import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import cors from 'cors';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import prisma from '../lib/prisma';
import '../lib/express-async-errors';
import { env } from '../config/env';
import { BucketService } from '../services/storage/bucket.service';
import { StorageService } from '../services/storage/storage.service';
import { LocalStorageDriver } from '../services/storage/local.driver';
import { LOCAL_OBJECT_PATH, localObjectUrl } from '../services/storage/local-object-url';
import { registerStorageProtocolRoutes } from '../lib/storage-protocol-routes';
import { createCorsOptionsDelegate } from '../middlewares/cors.middleware';
import { createBucketCorsLoader } from '../middlewares/bucketCors.middleware';
import { createApiErrorHandler } from '../middlewares/api-error.middleware';

// A project without MinIO: the API signs and serves the URLs of its own files.
const slug = `local-url-${Date.now()}`;
const scope = { caller: { serviceRole: true } };
let root: string;
let server: Server;
let baseUrl: string;
let storage: StorageService;

/** Signed URLs are absolute on BASE_HOST; this server listens elsewhere. */
const here = (url: string) => { const { pathname, search } = new URL(url); return `${baseUrl}${pathname}${search}`; };

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'motherbase-local-url-'));
  const buckets = new BucketService({ prisma } as any);
  buckets.dispatchWebhook = async () => undefined as any;
  storage = new StorageService({ prisma, BucketService: buckets, SettingsService: { get: async () => ({}) } } as any);
  (storage as any).driver = new LocalStorageDriver(root);
  await prisma.bucket.create({ data: { name: slug, slug, visibility: 'private' } as any });

  const app = express();
  const unused = () => { throw new Error('not under test here'); };
  app.use(cors(createCorsOptionsDelegate(async () => ({ origins: 'https://app.example' }), undefined, createBucketCorsLoader(buckets))));
  registerStorageProtocolRoutes(app, { resumable: unused, s3: unused, storage: () => storage });
  app.use(createApiErrorHandler({ isProduction: true }));
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise(resolve => { server?.close(resolve); });
  const bucket = await prisma.bucket.findUnique({ where: { slug } });
  if (bucket) {
    await prisma.file.deleteMany({ where: { bucketId: bucket.id } });
    await prisma.bucket.delete({ where: { id: bucket.id } });
  }
  await rm(root, { recursive: true, force: true });
});

const presign = (objectKey: string, size: number) =>
  storage.presignUpload({ filename: objectKey, objectKey, size, mime: 'text/plain', bucketSlug: slug, scope });

describe('signed URLs of the local driver', () => {
  it('uploads through a signed URL, then downloads through another', async () => {
    const { file, uploadUrl, finalizeToken } = await presign('notes/été 1.txt', 5);
    const put = await fetch(here(uploadUrl), { method: 'PUT', body: 'hello', headers: { Origin: 'https://elsewhere.example' } });
    expect(put.status).toBe(200);
    // Any page may use a signed URL, and never with the visitor's cookies.
    expect(put.headers.get('access-control-allow-origin')).toBe('https://elsewhere.example');
    expect(put.headers.get('access-control-allow-credentials')).toBeNull();
    await storage.finalizeUpload(file.id, {}, finalizeToken);

    const { url, expiresAt } = await storage.getDownloadUrl(file.id, scope, 60);
    expect(expiresAt!.getTime()).toBeGreaterThan(Date.now());
    const got = await fetch(here(url));
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toContain('text/plain');
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await got.text()).toBe('hello');

    // The upload URL is still in its lifetime, and no longer changes anything.
    expect((await fetch(here(uploadUrl), { method: 'PUT', body: 'HELLO' })).status).toBe(409);
  });

  it('refuses a body that is not the size that was signed', async () => {
    const { uploadUrl } = await presign('size.txt', 5);
    expect((await fetch(here(uploadUrl), { method: 'PUT', body: 'too long' })).status).toBe(400);
    expect((await fetch(here(uploadUrl.replace('size=5', 'size=8')), { method: 'PUT', body: 'too long' })).status).toBe(403);
  });

  it('refuses a signature used for anything else, or too late', async () => {
    const { file, uploadUrl } = await presign('a.txt', 1);
    const token = new URL(uploadUrl).searchParams.get('token');
    const { bucket, key } = file;
    expect((await fetch(here(uploadUrl))).status).toBe(403);
    expect((await fetch(`${baseUrl}${LOCAL_OBJECT_PATH}/${bucket}/other.txt?size=1&token=${token}`, { method: 'PUT', body: 'x' })).status).toBe(403);
    expect((await fetch(`${baseUrl}${LOCAL_OBJECT_PATH}/${bucket}/${key}`)).status).toBe(403);
    expect((await fetch(here(localObjectUrl({ method: 'GET', bucket, key }, -1)))).status).toBe(403);
    expect((await fetch(`${baseUrl}${LOCAL_OBJECT_PATH}/${bucket}/%E0%A4%A?token=${token}`)).status).toBe(400);
  });

  it('holds the project to its disk quota', async () => {
    const quota = env.STORAGE_QUOTA_GB;
    env.STORAGE_QUOTA_GB = 1 / 1024 ** 3; // one byte
    try {
      await expect(presign('quota.txt', 2)).rejects.toMatchObject({ statusCode: 413 });
    } finally {
      env.STORAGE_QUOTA_GB = quota;
    }
  });
});
