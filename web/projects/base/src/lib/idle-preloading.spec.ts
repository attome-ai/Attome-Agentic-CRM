import { afterEach, describe, expect, it, vi } from 'vitest';

import { prefetchWhenIdle, preloadAllowed } from './idle-preloading';

describe('prefetchWhenIdle (AA12-T1)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fetches once the browser is idle, and ignores a failed fetch', async () => {
    let idle: (() => void) | undefined;
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
      idle = cb;
      return 1;
    });
    const load = vi.fn(() => Promise.reject(new Error('offline')));

    prefetchWhenIdle(load, {});
    expect(load).not.toHaveBeenCalled();
    idle?.();
    expect(load).toHaveBeenCalledTimes(1);
    await Promise.resolve();
  });

  it('never fetches when the person saves data or the connection is 2G', () => {
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
      cb();
      return 1;
    });
    const load = vi.fn(() => Promise.resolve());
    prefetchWhenIdle(load, { connection: { saveData: true } });
    prefetchWhenIdle(load, { connection: { effectiveType: '2g' } });
    expect(load).not.toHaveBeenCalled();
  });

  it('holds back when the person saves data or the connection is 2G', () => {
    expect(preloadAllowed({})).toBe(true);
    expect(preloadAllowed({ connection: { effectiveType: '4g' } })).toBe(true);
    expect(preloadAllowed({ connection: { saveData: true } })).toBe(false);
    expect(preloadAllowed({ connection: { effectiveType: '2g' } })).toBe(false);
    expect(preloadAllowed({ connection: { effectiveType: 'slow-2g' } })).toBe(false);
  });
});
