import { describe, expect, it } from 'vitest';
import { refusalIn } from './record-steps';

describe('the answer to a combined save', () => {
  it('names the step that was refused, not those that did not run because of it', () => {
    const answer = { results: [
      { ref: 'r1', status: 424 },
      { ref: 'r2', status: 422, error: { code: 'validation', message: 'No price.', details: [{ field: 'unit_price', code: 'no_price', message: 'No price.' }] } },
    ] };
    expect(refusalIn(answer)).toMatchObject({ ref: 'r2', error: { status: 422 } });
    expect(refusalIn({ results: [{ ref: 'r1', status: 201 }] })).toBeNull();
  });
});
