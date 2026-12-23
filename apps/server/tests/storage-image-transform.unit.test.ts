import { describe, expect, it, vi } from 'vitest';
import { Readable } from 'stream';
import sharp from 'sharp';
import {
  outputFormat,
  outputSize,
  parseTransformOptions,
  signRenderToken,
  transformImage,
  verifyRenderToken,
} from '../services/storage/image-transform';
import { RenderCache } from '../services/storage/render-cache';
import { ImageRenderService } from '../services/storage/image-render.service';

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#3366ff' } }).png().toBuffer();
}

async function render(...args: Parameters<typeof transformImage>) {
  return sharp((await transformImage(...args)).data).metadata();
}

describe('parseTransformOptions', () => {
  it('reads the Supabase query keys and ignores everything else', () => {
    expect(parseTransformOptions({ width: '200', resize: 'contain', token: 'x' })).toEqual({ width: 200, resize: 'contain' });
    expect(parseTransformOptions({ token: 'x' })).toBeNull();
  });

  it('refuses values outside Supabase limits', () => {
    expect(() => parseTransformOptions({ width: '2501' })).toThrow(/width/);
    expect(() => parseTransformOptions({ quality: '5' })).toThrow(/quality/);
    expect(() => parseTransformOptions({ format: 'gif' })).toThrow(/format/);
  });
});

describe('outputFormat', () => {
  it('negotiates WebP only when no format was asked for', () => {
    expect(outputFormat({}, 'image/png', 'image/avif,image/webp,*/*')).toBe('image/webp');
    expect(outputFormat({}, 'image/png', '*/*')).toBe('image/png');
    expect(outputFormat({ format: 'origin' }, 'image/png', 'image/webp')).toBe('image/png');
    expect(outputFormat({ format: 'avif' }, 'image/png')).toBe('image/avif');
  });
});

describe('transformImage', () => {
  it('resizes within the box for contain and to the box for cover', async () => {
    const source = await png(400, 200);
    const contained = await render(source, { width: 100, height: 100, resize: 'contain' }, 'image/png');
    expect([contained.width, contained.height]).toEqual([100, 50]);
    const covered = await render(source, { width: 100, height: 100 }, 'image/webp');
    expect([covered.width, covered.height, covered.format]).toEqual([100, 100, 'webp']);
  });

  it('bounds the result when the request names one side or none', () => {
    expect(outputSize({ width: 1000, height: 10_000 }, { width: 2500 })).toEqual({ width: 250, height: 2500 });
    expect(outputSize({ width: 6000, height: 4000 }, { quality: 80 })).toEqual({ width: 2500, height: 1667 });
    expect(outputSize({ width: 400, height: 200 }, { height: 100 })).toEqual({ width: 200, height: 100 });
  });

  it('answers a large AVIF in WebP, and says so', async () => {
    const source = await png(20, 20);
    expect((await transformImage(source, { width: 100, height: 100 }, 'image/avif')).mime).toBe('image/avif');
    const large = await transformImage(source, { width: 2500, height: 2500 }, 'image/avif');
    expect([large.mime, (await sharp(large.data).metadata()).format]).toEqual(['image/webp', 'webp']);
  });

  it('turns a photo upright before measuring it', async () => {
    const sideways = await sharp(await png(400, 200)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const upright = await render(sideways, { width: 100 }, 'image/jpeg');
    expect([upright.width, upright.height]).toEqual([100, 200]);
  });
});

describe('render tokens', () => {
  const claim = { bucket: 'avatars', key: 'u1/me.png', options: { width: 100 } };

  it('binds the object, the transform and the expiry', () => {
    const token = signRenderToken(claim, Date.now() + 60_000, 'secret');
    expect(verifyRenderToken(token, claim, 'secret')).toBe(true);
    expect(verifyRenderToken(token, { ...claim, options: { width: 2000 } }, 'secret')).toBe(false);
    expect(verifyRenderToken(token, { ...claim, key: 'u2/me.png' }, 'secret')).toBe(false);
    expect(verifyRenderToken(signRenderToken(claim, Date.now() - 1, 'secret'), claim, 'secret')).toBe(false);
  });
});

describe('RenderCache', () => {
  const limits = { concurrency: 1, maxWaiting: 1, maxBytes: 10, ttlMs: 60_000 };
  const image = (size: number) => ({ data: Buffer.alloc(size), mime: 'image/webp' });

  /** A render that ends when told to. */
  function pending() {
    let finish!: () => void;
    const render = vi.fn(() => new Promise<ReturnType<typeof image>>(resolve => { finish = () => resolve(image(4)); }));
    return { render, finish: () => finish() };
  }

  it('renders identical requests once, together or in turn', async () => {
    const cache = new RenderCache(limits);
    const { render, finish } = pending();
    const both = Promise.all([cache.get('a', render), cache.get('a', render)]);
    finish();
    await both;
    await cache.get('a', render);
    expect(render).toHaveBeenCalledOnce();
  });

  it('runs one at a time, queues the next and turns the rest away', async () => {
    const cache = new RenderCache(limits);
    const [first, second, third] = [pending(), pending(), pending()];
    const a = cache.get('a', first.render);
    const b = cache.get('b', second.render);
    await expect(cache.get('c', third.render)).rejects.toMatchObject({ statusCode: 503 });
    expect(second.render).not.toHaveBeenCalled();
    first.finish();
    await a;
    await vi.waitFor(() => expect(second.render).toHaveBeenCalledOnce());
    second.finish();
    await b;
  });

  it('frees the slot of a render that fails, and does not remember it', async () => {
    const cache = new RenderCache(limits);
    await expect(cache.get('a', async () => { throw new Error('bad image'); })).rejects.toThrow('bad image');
    await expect(cache.get('a', async () => image(1))).resolves.toEqual(image(1));
  });

  it('drops the least recently used result past its size', async () => {
    const cache = new RenderCache(limits);
    const again = vi.fn(async () => image(4));
    await cache.get('a', async () => image(4));
    await cache.get('b', async () => image(4));
    await cache.get('a', again);
    await cache.get('c', async () => image(4));
    await cache.get('a', again);
    expect(again).not.toHaveBeenCalled();
    await cache.get('b', again);
    expect(again).toHaveBeenCalledOnce();
  });
});

describe('ImageRenderService', () => {
  const serviceWith = (settings: object, object: { mime: string; contentLength: number }) =>
    new ImageRenderService({
      SettingsService: { get: async () => settings },
      StorageService: {
        streamFileByKey: async () => ({ ...object, body: Readable.from(Buffer.alloc(0)) }),
      },
    } as any);

  it('refuses when the project switched transformations off', async () => {
    const svc = serviceWith({ enabled: false }, { mime: 'image/png', contentLength: 10 });
    await expect(svc.renderAuthenticated('b', 'k', {}, {})).rejects.toMatchObject({ statusCode: 403 });
  });

  it('authorizes every request, cached or not', async () => {
    const body = await png(40, 20);
    const streamFileByKey = vi.fn(async () => ({
      mime: 'image/png', contentLength: body.length, version: 'authorizes-every-request', body: Readable.from([body]),
    }));
    const svc = new ImageRenderService({ SettingsService: { get: async () => ({}) }, StorageService: { streamFileByKey } } as any);
    const first = await svc.renderAuthenticated('b', 'k', {}, { width: 10 });
    expect(first.contentLength).toBeGreaterThan(0);
    streamFileByKey.mockRejectedValueOnce(new Error('forbidden'));
    await expect(svc.renderAuthenticated('b', 'k', {}, { width: 10 })).rejects.toThrow('forbidden');
  });

  it('refuses a source over the size ceiling and a non-image', async () => {
    await expect(serviceWith({ maxSourceBytes: 5 }, { mime: 'image/png', contentLength: 10 })
      .renderAuthenticated('b', 'k', {}, {})).rejects.toMatchObject({ statusCode: 413 });
    await expect(serviceWith({}, { mime: 'application/pdf', contentLength: 10 })
      .renderAuthenticated('b', 'k', {}, {})).rejects.toMatchObject({ statusCode: 400 });
  });
});
