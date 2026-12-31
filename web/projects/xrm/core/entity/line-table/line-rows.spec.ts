import { MOST_STEPS } from '@attome/xrm/core/entity/data';
import { describe, expect, it } from 'vitest';

import {
  changesOf, isBlank, isChanged, keptSince, knownNow, newRow, refOf, stepsAgain, stepsOf, storedRow, typedIn, unknownNow,
} from './line-rows';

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
    // A stored line says that the price it has no longer holds, or the server would keep it.
    expect(changesOf(typedIn(storedRow('l1', 1, { product_ref: 'p1', unit_price: 100 }), { product_ref: 'p2' }, {}, ['unit_price'])))
      .toEqual({ product_ref: 'p2', unit_price: null });
  });

  it('drops what the server said once nobody can say what holds now, and keeps what somebody typed', () => {
    const row = knownNow(typedIn(newRow(), { product_ref: 'p1' }), { values: { unit_price: 100, vat_category: 'reduced' }, missing: {} });
    expect(unknownNow(typedIn(row, { quantity: 50, unit_price: 80 }), ['unit_price', 'vat_category']).now)
      .toEqual({ product_ref: 'p1', quantity: 50, unit_price: 80 });
  });

  it('keeps what is typed in a line while it is on its way, as a change of what is stored', () => {
    const sent = typedIn(newRow(), { product_ref: 'p1', quantity: 4 });
    const stored = storedRow('l1', 1, { product_ref: 'p1', quantity: 4, unit_price: 100 }, sent.key);
    expect(isChanged(keptSince(sent, sent, stored))).toBe(false);
    const since = keptSince(sent, typedIn(sent, { quantity: 5 }), stored);
    expect([since.id, since.key, changesOf(since), [...since.typed]]).toEqual(['l1', sent.key, { quantity: 5 }, ['quantity']]);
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

  // regression: a document's currency and one of its lines were never saved together. The server moves the lines first, which makes them a newer version.
  it('sends lines again that only the server changed, and none that somebody else did', () => {
    const before = [storedRow('l1', 3, { quantity: 2, unit_price: 10.55, note: null }), storedRow('l2', 1, { quantity: 1, unit_price: 5, note: null })];
    const [steps] = stepsOf(LIST, 'q1', [typedIn(before[0], { quantity: 4 }), typedIn(newRow(), { quantity: 1 })], [before[1]], asIs);
    const again = (first: object, places = 0) => stepsAgain(steps, before, [
      storedRow('l1', 4, { quantity: 2, unit_price: 11, note: null, ...first }), storedRow('l2', 2, { quantity: 1, unit_price: 5, note: null }),
    ], new Set(['unit_price']), places);
    expect(again({})?.map(step => [step.method, step.if_match])).toEqual([['delete', 2], ['update', 4], ['create', undefined]]);
    // Not rounded but changed, in an amount or in anything else.
    expect(again({}, 2)).toBeNull();
    expect(again({ quantity: 3 })).toBeNull();
    // Taken away by somebody else.
    expect(stepsAgain(steps, before, [], new Set(), 0)).toBeNull();
  });
});
