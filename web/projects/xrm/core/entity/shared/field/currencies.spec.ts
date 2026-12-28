import { describe, expect, it } from 'vitest';
import { holdsCurrency } from './currencies';

describe('a field that holds a currency', () => {
  it.each(['currency', 'invoice_currency', 'currency_code', 'base_currency_code'])('is known by its name: %s', name => {
    expect(holdsCurrency({ name, field_type: 'text' })).toBe(true);
  });

  it('is a text, and names a currency and nothing about one', () => {
    expect(holdsCurrency({ name: 'currency', field_type: 'number' })).toBe(false);
    expect(holdsCurrency({ name: 'currency_note', field_type: 'text' })).toBe(false);
    expect(holdsCurrency({ name: 'cryptocurrency', field_type: 'text' })).toBe(false);
    expect(holdsCurrency(null)).toBe(false);
  });
});
