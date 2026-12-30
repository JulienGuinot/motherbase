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

  it('keeps one timer when woken during a pass', async () => {
    const pass = vi.fn(() => new Promise<boolean>(resolve => setTimeout(() => resolve(true), 100)));
    const { instance } = poller(pass);
    await vi.advanceTimersByTimeAsync(2_050);
    instance.wake();
    instance.wake();
    await vi.advanceTimersByTimeAsync(1_000);
    pass.mockClear();
    await vi.advanceTimersByTimeAsync(21_000);
    instance.stop();
    expect(pass.mock.calls.length).toBeLessThanOrEqual(11);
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
