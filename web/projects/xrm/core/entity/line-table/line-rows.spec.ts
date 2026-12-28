import { describe, expect, it } from 'vitest';

import { MOST_STEPS, changesOf, isBlank, isChanged, knownNow, newRow, refOf, refusalIn, stepsOf, storedRow, typedIn } from './line-rows';

const LIST = { entity: 'quote_line', via: 'quote_ref' };
const asIs = (values: Record<string, unknown>) => values;

describe('the rows of a table of lines', () => {
  it('begins a new line with the first thing typed in it', () => {
    const row = newRow();
    expect(isBlank(row)).toBe(true);
    const typed = typedIn(row, { product_ref: 'p1' }, { quantity: 1 });
    expect(typed.now).toEqual({ quantity: 1, product_ref: 'p1' });
    expect(isBlank(typed)).toBe(false);
    // What it began with does not make it a line.
    expect(isBlank(typedIn(typed, { product_ref: null }))).toBe(true);
  });

  it('takes what the server knows, except where somebody typed', () => {
    const row = typedIn(newRow(), { product_ref: 'p1' });
    const answer = { values: { unit_price: 100, vat_category: 'standard' }, missing: { discount: 'none' } };
    expect(knownNow(row, answer).now).toMatchObject({ unit_price: 100, vat_category: 'standard' });
    const typed = typedIn(row, { unit_price: 90, discount: 5 });
    expect(knownNow(typed, answer)).toMatchObject({ now: { unit_price: 90, vat_category: 'standard' }, missing: {} });
  });

  // regression: a line saved right after its product changed was stored with the price of the product before.
  it('drops the price of the product before, until the new one is known', () => {
    const row = knownNow(typedIn(newRow(), { product_ref: 'p1' }, { quantity: 1 }), { values: { unit_price: 100 } });
    const other = typedIn(row, { product_ref: 'p2' }, {}, ['unit_price']);
    expect(other.now).toEqual({ quantity: 1, product_ref: 'p2' });
    expect(typedIn(row, { product_ref: 'p2', unit_price: 70 }, {}, ['unit_price']).now).toMatchObject({ unit_price: 70 });
  });

  it('knows a line that is as it is stored', () => {
    const row = storedRow('l1', 3, { quantity: '2.000', note: null });
    expect(isChanged(typedIn(row, { quantity: 2, note: '' }))).toBe(false);
    const changed = typedIn(row, { quantity: 3, note: 'x' });
    expect(changesOf(changed)).toEqual({ quantity: 3, note: 'x' });
    expect(changesOf(typedIn(storedRow('l1', 3, { note: 'x' }), { note: '' }))).toEqual({ note: null });
  });

  it('saves what was taken away first, then changes, then new lines', () => {
    const gone = storedRow('l1', 1, {});
    const kept = storedRow('l2', 1, { quantity: 1 });
    const changed = typedIn(storedRow('l3', 4, { quantity: 1 }), { quantity: 2 });
    const added = typedIn(newRow(), { quantity: 5 });
    const steps = stepsOf(LIST, 'q1', [kept, changed, added, newRow()], [gone], values => ({ ...values, unit_price_currency: 'SAR' }));
    expect(steps).toEqual([[
      { ref: refOf(gone), method: 'delete', entity: 'quote_line', id: 'l1', if_match: 1 },
      { ref: refOf(changed), method: 'update', entity: 'quote_line', id: 'l3', if_match: 4, body: { quantity: 2, unit_price_currency: 'SAR' } },
      { ref: refOf(added), method: 'create', entity: 'quote_line', body: { quantity: 5, unit_price_currency: 'SAR', quote_ref: 'q1' } },
    ]]);
  });

  it('sends no more at once than the server takes', () => {
    const rows = Array.from({ length: MOST_STEPS + 1 }, () => typedIn(newRow(), { quantity: 1 }));
    expect(stepsOf(LIST, 'q1', rows, [], asIs).map(group => group.length)).toEqual([MOST_STEPS, 1]);
    expect(stepsOf(LIST, 'q1', [], [], asIs)).toEqual([]);
  });

  it('finds the step that was refused, not those that did not run because of it', () => {
    const answer = { results: [
      { ref: 'r1', status: 424 },
      { ref: 'r2', status: 422, error: { code: 'validation', message: 'No price.', details: [{ field: 'unit_price', code: 'no_price', message: 'No price.' }] } },
    ] };
    expect(refusalIn(answer)).toMatchObject({ ref: 'r2', error: { status: 422 } });
    expect(refusalIn({ results: [{ ref: 'r1', status: 201 }] })).toBeNull();
  });
});
