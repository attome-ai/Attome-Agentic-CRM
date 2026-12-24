import { describe, expect, it } from 'vitest';
import { codeFor, moved, nextColour, problemOf, rowsOf, valuesOf } from './option-rows';

const rows = rowsOf([
  { code: 'low', label_en: 'Low', order: 2 },
  { code: 'high', label_en: 'High', label_ar: 'عالية', colour: '#dc2626', order: 1 },
  { code: 'old', label_en: 'Old', retired: true },
], true);

describe('the choices of a list', () => {
  it('stand in the order people see them, one without a place last', () => {
    expect(rows.map(row => [row.code, row.offered])).toEqual([['high', true], ['low', true], ['old', false]]);
  });

  it('are kept by the place they have, without what is empty', () => {
    expect(valuesOf(moved(rows, 2, 0))).toEqual([
      { code: 'old', label_en: 'Old', order: 1, retired: true },
      { code: 'high', label_en: 'High', label_ar: 'عالية', colour: '#dc2626', order: 2 },
      { code: 'low', label_en: 'Low', order: 3 },
    ]);
  });

  it('take a code from their name that no other has', () => {
    expect(codeFor('Very high', rows)).toBe('very_high');
    expect(codeFor('High', rows)).toBe('high_2');
    // A name in Arabic alone gives none: somebody writes it.
    expect(codeFor('عالية', rows)).toBe('');
  });

  it('get a colour that is free', () => {
    expect(nextColour(rows)).toBe('#2563eb');
    expect(nextColour([{ ...rows[0], colour: '#2563eb' }])).toBe('#16a34a');
  });

  it('say what keeps them from being saved', () => {
    const wrong = (part: object) => problemOf([{ ...rows[0], ...part }, rows[1]]);
    expect(problemOf(rows)).toBeNull();
    expect(wrong({ english: ' ' })?.key).toBe('optionSets.needName');
    expect(wrong({ code: 'very high' })).toEqual({ key: 'optionSets.needCode', about: { name: 'High' } });
    expect(wrong({ code: 'low' })).toEqual({ key: 'optionSets.sameCode', about: { code: 'low' } });
    expect(problemOf([rows[2]])?.key).toBe('optionSets.needOne');
  });
});
