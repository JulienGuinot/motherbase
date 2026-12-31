import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueuePoller } from '../lib/schedulers';

const HOUR_MS = 60 * 60_000;

describe('QueuePoller', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function poller(pass: () => Promise<boolean>, mayBackOff?: () => boolean) {
    const onError = vi.fn();
    const instance = new QueuePoller({ pass, onError, mayBackOff });
    instance.start();
    return { instance, onError };
  }

  it('asks an empty queue at least 90% less often than every 2 seconds', async () => {
    const pass = vi.fn(async () => false);
    const { instance } = poller(pass);
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    instance.stop();
    expect(pass.mock.calls.length).toBeLessThan((HOUR_MS / 2_000) * 0.1);
    expect(pass.mock.calls.length).toBeGreaterThanOrEqual(59);
  });

  it('keeps the busy pace while there is work', async () => {
    const pass = vi.fn(async () => true);
    const { instance } = poller(pass);
    await vi.advanceTimersByTimeAsync(20_000);
    instance.stop();
    expect(pass).toHaveBeenCalledTimes(10);
  });

  it('runs at once when woken, then goes back to the busy pace', async () => {
    let work = false;
    const pass = vi.fn(async () => work);
    const { instance } = poller(pass);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    pass.mockClear();

    work = true;
    instance.wake();
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pass).toHaveBeenCalledTimes(2);
    instance.stop();
  });

  it('runs once more, at once, when woken during a pass that found nothing', async () => {
    let active = 0;
    let peak = 0;
    const pass = vi.fn(async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 100));
      active--;
      return false;
    });
    const { instance } = poller(pass);
    await vi.advanceTimersByTimeAsync(2_050);
    instance.wake();
    instance.wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(pass).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pass).toHaveBeenCalledTimes(2);
    expect(peak).toBe(1);
    instance.stop();
  });

  it('cancels the scheduled tick when a wake starts a pass just before it', async () => {
    const pass = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 200));
      return true;
    });
    const { instance } = poller(pass);
    await vi.advanceTimersByTimeAsync(1_950);
    instance.wake();
    await vi.advanceTimersByTimeAsync(250);
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pass).toHaveBeenCalledTimes(2);
    instance.stop();
  });

  it('retries at the busy pace after an error, and while its wake-up signal is down', async () => {
    const failing = vi.fn(async () => { throw new Error('database down'); });
    const { instance, onError } = poller(failing);
    await vi.advanceTimersByTimeAsync(20_000);
    instance.stop();
    expect(onError).toHaveBeenCalledTimes(10);

    const deaf = vi.fn(async () => false);
    const second = poller(deaf, () => false);
    await vi.advanceTimersByTimeAsync(20_000);
    second.instance.stop();
    expect(deaf).toHaveBeenCalledTimes(10);
  });

  it('does nothing once stopped, even if woken', async () => {
    const pass = vi.fn(async () => true);
    const { instance } = poller(pass);
    instance.stop();
    instance.wake();
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(pass).not.toHaveBeenCalled();
  });
});
