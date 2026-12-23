import { HttpException } from '../../exceptions/http-exception';
import type { TransformedImage } from './image-transform';

interface Entry {
  image: TransformedImage;
  expires: number;
}

export interface RenderLimits {
  /** Images encoded at once, over the whole process. */
  concurrency: number;
  /** Renders that may wait for a slot before new ones are turned away. */
  maxWaiting: number;
  maxBytes: number;
  ttlMs: number;
}

/**
 * What stands between a public URL and the encoder.
 *
 * Encoding one image costs seconds of CPU, and any visitor can ask for a new
 * size of a public object. So: a bounded number at a time, identical requests
 * share one render, and the most recently used results are kept in memory. The
 * caller has authorized the read before it asks here.
 */
export class RenderCache {
  /** Oldest use first: a Map iterates in insertion order. */
  private entries = new Map<string, Entry>();
  private bytes = 0;
  private inFlight = new Map<string, Promise<TransformedImage>>();
  private running = 0;
  private waiting: Array<() => void> = [];

  constructor(private limits: RenderLimits) {}

  async get(key: string, render: () => Promise<TransformedImage>): Promise<TransformedImage> {
    const cached = this.read(key);
    if (cached) return cached;
    const current = this.inFlight.get(key);
    if (current) return current;

    const started = this.inSlot(render)
      .then(image => {
        this.store(key, image);
        return image;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, started);
    return started;
  }

  private read(key: string): TransformedImage | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.remove(key, entry);
    if (entry.expires <= Date.now()) return null;
    this.entries.set(key, entry);
    this.bytes += entry.image.data.length;
    return entry.image;
  }

  private store(key: string, image: TransformedImage): void {
    if (image.data.length > this.limits.maxBytes) return;
    this.entries.set(key, { image, expires: Date.now() + this.limits.ttlMs });
    this.bytes += image.data.length;
    for (const [oldest, entry] of this.entries) {
      if (this.bytes <= this.limits.maxBytes) break;
      this.remove(oldest, entry);
    }
  }

  private remove(key: string, entry: Entry): void {
    this.entries.delete(key);
    this.bytes -= entry.image.data.length;
  }

  private async inSlot<T>(work: () => Promise<T>): Promise<T> {
    if (this.running < this.limits.concurrency) {
      this.running += 1;
    } else {
      if (this.waiting.length >= this.limits.maxWaiting) {
        throw new HttpException('Too many images are being transformed, try again shortly', 503);
      }
      // The slot is handed over by the render that ends, already counted.
      await new Promise<void>(resolve => this.waiting.push(resolve));
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}
