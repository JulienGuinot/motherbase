import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectDisk } from '../services/storage/project-disk';

describe('ProjectDisk', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('counts what it let through until it measures again', async () => {
    const measure = vi.fn(async () => 60);
    const disk = new ProjectDisk(measure, 100);
    await disk.assertRoom(30);
    await expect(disk.assertRoom(30)).rejects.toMatchObject({ statusCode: 413 });
    await disk.assertRoom(10);
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('measures again before refusing, so freed space counts', async () => {
    let used = 95;
    const disk = new ProjectDisk(async () => used, 100);
    await expect(disk.assertRoom(10)).rejects.toMatchObject({ statusCode: 413 });
    used = 20;
    vi.advanceTimersByTime(3_000);
    await expect(disk.assertRoom(10)).resolves.toBeUndefined();
  });

  it('never refuses an object that shrinks, nor anything without a quota', async () => {
    const full = async () => 1_000;
    await expect(new ProjectDisk(full, 100).assertRoom(-5)).resolves.toBeUndefined();
    await expect(new ProjectDisk(full, 0).assertRoom(5)).resolves.toBeUndefined();
  });
});
