import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayerCatalogRegistry } from './layer-registry';
import { WarnOnceMissingHandler } from './missing-handler';

describe('WarnOnceMissingHandler', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows nothing while a deferred catalog may bring the key, and the key once none can', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    TestBed.configureTestingModule({ providers: [WarnOnceMissingHandler] });
    const registry = TestBed.inject(LayerCatalogRegistry);
    const handler = TestBed.inject(WarnOnceMissingHandler);
    const start = vi.fn();

    registry.expectDeferred(start);
    expect(handler.handle('serviceSla.title')).toBe('');
    expect(start).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();

    registry.deferredSettled();
    expect(handler.handle('serviceSla.title')).toBe('serviceSla.title');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
