import { describe, expect, it } from 'vitest';

import { asciiDigits, plainCode } from './digits';

describe('asciiDigits', () => {
  it('reads Arabic and Persian digits, and leaves the rest', () => {
    expect(asciiDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(asciiDigits('۰۱۲۳۴۵۶۷۸۹ x-7')).toBe('0123456789 x-7');
  });

  it('reads a code however it was typed', () => {
    expect(plainCode(' ١٢٣ 456 ')).toBe('123456');
  });
});
