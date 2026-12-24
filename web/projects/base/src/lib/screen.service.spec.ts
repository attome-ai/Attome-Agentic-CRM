import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenService } from './screen.service';

describe('ScreenService', () => {
  let changed: ((event: { matches: boolean }) => void) | undefined;

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: (_: string, listener: typeof changed) => { changed = listener; },
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('knows a phone, and hears when the window is no longer one', () => {
    const screen = TestBed.inject(ScreenService);
    expect(screen.phone()).toBe(true);
    changed?.({ matches: false });
    expect(screen.phone()).toBe(false);
  });
});
