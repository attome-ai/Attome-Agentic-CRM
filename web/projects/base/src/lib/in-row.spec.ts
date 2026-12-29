import { describe, expect, it } from 'vitest';
import { inRow } from './in-row';

describe('inRow', () => {
  it('puts names one after another with the comma of the reader’s language', () => {
    expect(inRow(['Due date', 'Amount'], { current: () => 'en' })).toBe('Due date, Amount');
    expect(inRow(['تاريخ الاستحقاق', 'المبلغ'], { current: () => 'ar' })).toBe('تاريخ الاستحقاق، المبلغ');
    expect(inRow([], { current: () => 'ar' })).toBe('');
  });
});
