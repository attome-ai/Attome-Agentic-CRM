import { describe, expect, it } from 'vitest';

import { clip, displayLength, isArabic, lengthState, lineChanges } from './seo-text';

describe('the words search engines show (E13-T12)', () => {
  it('counts what a reader sees, not combining marks', () => {
    expect(displayLength('مَرْحَبًا')).toBe(5);
    expect(displayLength('')).toBe(0);
    expect(displayLength(null)).toBe(0);
  });

  it('places a length in its band', () => {
    expect([0, 10, 45, 61].map(length => lengthState(length, 30, 60))).toEqual(['empty', 'short', 'ok', 'long']);
  });

  it('spots Arabic script and clips to the preview width', () => {
    expect(isArabic('الأسعار')).toBe(true);
    expect(isArabic('Pricing')).toBe(false);
    expect(clip('abcdef', 4)).toBe('abc…');
    expect(clip('abc', 4)).toBe('abc');
  });

  it('counts robots.txt lines added and removed', () => {
    expect(lineChanges('User-agent: *\nDisallow: /a', 'User-agent: *\nDisallow: /b\nDisallow: /c')).toEqual({ added: 2, removed: 1 });
  });
});
