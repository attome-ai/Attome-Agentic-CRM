import { describe, expect, it } from 'vitest';
import { periodBefore, periodBody } from './periods';

describe('two periods to compare', () => {
  // regression: the last day was left out, and the days were those of London.
  it('hands days over as moments of the clock they were counted on, the last day included', () => {
    expect(periodBody({ from: '2025-01-01', to: '2025-03-31' }, 'UTC')).toEqual({ from: '2025-01-01T00:00:00.000Z', to: '2025-04-01T00:00:00.000Z' });
    expect(periodBody({ from: '2025-01-01', to: '2025-01-01' }, 'Asia/Riyadh')).toEqual({ from: '2024-12-31T21:00:00.000Z', to: '2025-01-01T21:00:00.000Z' });
  });

  it('has nothing to ask while a day is missing or they stand the wrong way round', () => {
    expect(periodBody({ from: '', to: '2025-01-01' })).toBeNull();
    expect(periodBody({ from: '2025-01-01', to: '' })).toBeNull();
    expect(periodBody({ from: '2025-04-01', to: '2025-01-01' })).toBeNull();
  });

  it('sets the stretch right before beside the one that was clicked', () => {
    expect(periodBefore({ from: '2026-03-01', to: '2026-03-31' })).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodBefore({ from: '2026-01-01', to: '2026-03-31' })).toEqual({ from: '2025-10-01', to: '2025-12-31' });
    expect(periodBefore({ from: '2026-03-08', to: '2026-03-14' })).toEqual({ from: '2026-03-01', to: '2026-03-07' });
    expect(periodBefore({ from: '2026-03-08', to: '2026-03-08' })).toEqual({ from: '2026-03-07', to: '2026-03-07' });
  });
});
