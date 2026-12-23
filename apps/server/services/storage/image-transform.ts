import { createHmac } from 'node:crypto';
import sharp, { type FitEnum } from 'sharp';
import { z } from 'zod';
import { HttpException } from '../../exceptions/http-exception';
import { safeEqual } from '../../lib/safe-equal';

/**
 * Image transformations, in the shape Supabase's `/render/image` takes them:
 * `?width=&height=&resize=cover|contain|fill&quality=&format=origin|webp|avif`.
 *
 * The limits are Supabase's own, so a URL written against a Supabase project
 * behaves the same here: 1 to 2500 px per side, quality 20 to 100.
 */
export const MAX_TRANSFORM_DIMENSION = 2500;

const dimension = z.coerce.number().int().min(1).max(MAX_TRANSFORM_DIMENSION);

const transformSchema = z.object({
  width: dimension.optional(),
  height: dimension.optional(),
  resize: z.enum(['cover', 'contain', 'fill']).optional(),
  quality: z.coerce.number().int().min(20).max(100).optional(),
  format: z.enum(['origin', 'webp', 'avif']).optional(),
});

export type TransformOptions = z.infer<typeof transformSchema>;

/** Sources sharp decodes. SVG is left out on purpose: rasterising it runs a renderer over caller-supplied XML. */
const TRANSFORMABLE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/tiff', 'image/heic', 'image/heif']);

const FIT: Record<NonNullable<TransformOptions['resize']>, keyof FitEnum> = {
  cover: 'cover',
  // Supabase's `contain` keeps the whole image inside the box without padding,
  // which is sharp's `inside`, not its `contain` (that one letterboxes).
  contain: 'inside',
  fill: 'fill',
};

/**
 * Read transform options out of a query string. Only the five transform keys
 * are looked at, so the same query can carry `token` or `download` alongside.
 * Returns `null` when none are present, which callers read as "serve the
 * original".
 */
export function parseTransformOptions(query: Record<string, unknown>): TransformOptions | null {
  const picked = Object.fromEntries(
    Object.keys(transformSchema.shape)
      .filter(key => query[key] !== undefined && query[key] !== '')
      .map(key => [key, query[key]]),
  );
  if (!Object.keys(picked).length) return null;
  const parsed = transformSchema.safeParse(picked);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new HttpException(`Invalid transform option "${issue.path.join('.')}": ${issue.message}`, 400);
  }
  return parsed.data;
}

/** The query string for `options`, in a fixed key order so it can be signed. */
export function transformQuery(options: TransformOptions): URLSearchParams {
  const query = new URLSearchParams();
  for (const key of Object.keys(transformSchema.shape) as Array<keyof TransformOptions>) {
    if (options[key] !== undefined) query.set(key, String(options[key]));
  }
  return query;
}

/**
 * The output format. An explicit `format` wins; without one the image is
 * served as WebP to clients that say they accept it, which is what Supabase
 * does, and in its original format otherwise.
 */
export function outputFormat(options: TransformOptions, sourceMime: string, accept = ''): string {
  if (options.format === 'webp' || options.format === 'avif') return `image/${options.format}`;
  if (options.format === 'origin') return sourceMime;
  return accept.includes('image/webp') ? 'image/webp' : sourceMime;
}

export function isTransformable(mime: string): boolean {
  return TRANSFORMABLE.has(mime.toLowerCase());
}

/** Pixels a source may decode to. A phone's 48 MP photo fits; a decompression bomb does not. */
const MAX_SOURCE_PIXELS = 50_000_000;
/** AVIF above this costs several seconds of CPU, where WebP costs one. */
const MAX_AVIF_PIXELS = 1600 * 1600;
/** 0 to 9. sharp's default of 4 takes five times the CPU of 2, for files a few percent smaller. */
const AVIF_EFFORT = 2;
const ENCODE_TIMEOUT_SECONDS = 20;

// One thread per image: with libvips' own pool, a single render takes every
// core of the container and the API stops answering.
sharp.concurrency(1);

export interface TransformedImage {
  data: Buffer;
  /** What was encoded: an AVIF too large to be worth its CPU comes out as WebP. */
  mime: string;
}

/**
 * The size of the result, both sides always set. Bounded even when the request
 * names one side or none: `width=2500` of a tall image, or a mere `quality=80`,
 * would otherwise encode as many pixels as the source has.
 */
export function outputSize(source: { width: number; height: number }, options: TransformOptions): { width: number; height: number } {
  const { width, height } = options;
  if (width && height && options.resize !== 'contain') return { width, height };
  const wanted = width || height ? Math.min((width ?? Infinity) / source.width, (height ?? Infinity) / source.height) : 1;
  const scale = Math.min(wanted, MAX_TRANSFORM_DIMENSION / Math.max(source.width, source.height));
  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
}

/** Resize and re-encode `source`. Throws what sharp throws when it is no image it can decode. */
export async function transformImage(source: Buffer, options: TransformOptions, mime: string): Promise<TransformedImage> {
  const image = sharp(source, { failOn: 'error', limitInputPixels: MAX_SOURCE_PIXELS });
  const { autoOrient } = await image.metadata();
  const size = outputSize(autoOrient, options);
  const quality = options.quality ?? 80;
  const pipeline = image
    .rotate()
    .resize({ ...size, fit: options.width && options.height ? FIT[options.resize ?? 'cover'] : 'fill' })
    .timeout({ seconds: ENCODE_TIMEOUT_SECONDS });

  // HEIC decodes here but only AVIF encodes, in the same container.
  const wanted = /^image\/hei[cf]$/.test(mime) ? 'image/avif' : mime;
  const encoded = wanted === 'image/avif' && size.width * size.height > MAX_AVIF_PIXELS ? 'image/webp' : wanted;
  switch (encoded) {
    case 'image/webp': pipeline.webp({ quality }); break;
    case 'image/avif': pipeline.avif({ quality, effort: AVIF_EFFORT }); break;
    case 'image/jpeg': pipeline.jpeg({ quality, mozjpeg: true }); break;
    case 'image/png': pipeline.png({ quality }); break;
    // Anything else (gif, tiff) keeps sharp's default encoder for it.
  }
  return { data: await pipeline.toBuffer(), mime: encoded };
}

interface RenderClaim {
  bucket: string;
  key: string;
  options: TransformOptions;
}

/**
 * A signed render URL grants reading one object, at one transform, until one
 * time. All three are in the signature: a token for a 100 px thumbnail is not
 * a token for the original.
 */
export function signRenderToken(claim: RenderClaim, expiresAt: number, secret: string): string {
  const signature = createHmac('sha256', secret)
    .update(JSON.stringify(['storage-render-v1', claim.bucket, claim.key, transformQuery(claim.options).toString(), expiresAt]))
    .digest('base64url');
  return `${expiresAt}.${signature}`;
}

export function verifyRenderToken(token: unknown, claim: RenderClaim, secret: string, now = Date.now()): boolean {
  if (typeof token !== 'string') return false;
  const expiresAt = Number(token.split('.')[0]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  return safeEqual(token, signRenderToken(claim, expiresAt, secret));
}
