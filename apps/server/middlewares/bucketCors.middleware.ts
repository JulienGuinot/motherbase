import { Request } from 'express';
import { HTTP_ROUTES } from '@motherbase/contracts';
import { LOCAL_OBJECT_PATH } from '../services/storage/local-object-url';
import type { BucketCorsSettings } from './cors.middleware';
import type { BucketService } from '../services/storage/bucket.service';

/**
 * Paths whose next segment is a bucket slug, so the bucket's own CORS rules
 * apply: the storage API, and Supabase's public image render URL (which a
 * browser loads cross-origin exactly like a public object).
 */
const BUCKET_PATH_PREFIXES = [`${HTTP_ROUTES.storage}/`, `${HTTP_ROUTES.storageV1}/render/image/public/`];

/** The bucket slug a request path addresses, or null when it addresses none. */
export function bucketSlugOf(path: string): string | null {
  const prefix = BUCKET_PATH_PREFIXES.find(candidate => path.startsWith(candidate));
  if (!prefix) return null;
  return decodeURIComponent(path.slice(prefix.length).split('/')[0]) || null;
}

/**
 * A signed URL carries its own authorization, so any page holding one may use
 * it, as with the URLs MinIO and S3 serve. Session cookies are never accepted.
 */
const SIGNED_URL_CORS: BucketCorsSettings = {
  allowedOrigins: ['*'], allowedMethods: ['GET', 'HEAD', 'PUT'], allowedHeaders: ['*'], maxAgeSec: 3600,
};

/** Runs inside the global CORS delegate, before it answers OPTIONS. */
export function createBucketCorsLoader(service: Pick<BucketService, 'getBySlug' | 'getCors'>) {
  return async (req: Request) => {
    if (req.path.startsWith(`${LOCAL_OBJECT_PATH}/`)) return SIGNED_URL_CORS;
    const slug = bucketSlugOf(req.path);
    if (!slug) return null;
    const bucket = await service.getBySlug(slug);
    return service.getCors(bucket.id);
  };
}
