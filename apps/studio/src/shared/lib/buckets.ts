// Bucket timestamped items into `n` equal slots over the last `windowMs`,
// returning per-slot counts (oldest → newest). Used by the log activity charts.
export function bucketCounts(items: { at: string }[], n: number, windowMs: number, now = Date.now()): number[] {
  const start = now - windowMs;
  const slot = windowMs / n;
  const arr = new Array(n).fill(0);
  for (const it of items) {
    const t = Date.parse(it.at);
    if (Number.isNaN(t) || t < start) continue;
    const idx = Math.min(n - 1, Math.floor((t - start) / slot));
    arr[idx] += 1;
  }
  return arr;
}

/** When each of `bucketCounts`' slots starts, as ISO strings, for a time axis. */
export function bucketStarts(n: number, windowMs: number, now = Date.now()): string[] {
  const start = now - windowMs;
  const slot = windowMs / n;
  return Array.from({ length: n }, (_, i) => new Date(start + i * slot).toISOString());
}
