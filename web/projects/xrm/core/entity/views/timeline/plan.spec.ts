import { describe, expect, it } from 'vitest';

import { layOut, placeBetween } from './plan';

describe('placeBetween', () => {
  it('is a share of the width, cut at both ends', () => {
    expect(placeBetween(2, 4, 0, 8)).toEqual({ offset: 25, width: 25 });
    expect(placeBetween(-4, 4, 0, 8)).toEqual({ offset: 0, width: 50 });
    expect(placeBetween(4, 40, 0, 8)).toEqual({ offset: 50, width: 50 });
  });

  it('is nothing for what lies outside or has no time', () => {
    expect(placeBetween(8, 9, 0, 8)).toBeNull();
    expect(placeBetween(-2, 0, 0, 8)).toBeNull();
    expect(placeBetween(NaN, 4, 0, 8)).toBeNull();
  });
});

describe('layOut', () => {
  const at = ([from, to]: [number, number]) => placeBetween(from, to, 0, 10);

  // regression: two things at the same time stood on one another, and one of them could not be seen.
  it('puts what overlaps on lines of its own, and uses a line again once it is free', () => {
    const { bars, lanes } = layOut<[number, number]>([[4, 8], [0, 5], [5, 9], [20, 30]], at);
    expect(bars.map(b => [b.item, b.lane])).toEqual([[[0, 5], 0], [[4, 8], 1], [[5, 9], 0]]);
    expect(lanes).toBe(2);
  });

  it('keeps an empty row one line high', () => {
    expect(layOut<[number, number]>([], at)).toEqual({ bars: [], lanes: 1 });
  });
});
