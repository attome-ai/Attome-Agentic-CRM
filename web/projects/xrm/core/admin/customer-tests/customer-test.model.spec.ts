import { describe, expect, it } from 'vitest';

import { type CustomerTest, NEW_CHECK, type TestDraft, definitionOf, draftOf, freshName, isByHand, missingIn, recordsOf } from './customer-test.model';

const test = (definition: object) => ({ name: 'A test', definition } as unknown as CustomerTest);

describe('a customer test as its page edits it (Z15-T15)', () => {
  it('comes back as it was stored, with everything a check can say', () => {
    const definition = {
      as_role: 'Sales Rep',
      given: [{ entity: 'account', ref: 'Account 1', record: { name: 'Acme', amount: 12, owner: { $ref: '@caller' } } }],
      when: [{ op: 'update', entity: 'account', ref: 'Account 1', values: { name: 'Acme 2' } }, { op: 'delete', entity: 'account', ref: 'Account 1', values: {} }],
      expect: [
        { entity: 'account', ref: 'Account 1', attribute: 'name', equals: 'Acme 2' },
        { error: 'forbidden' },
        // regression: these two came back as a field without a name and were lost on saving.
        { entity: 'deal', action: 'delete', allowed: false },
        { flow: 'welcome', entity: 'account', ref: 'Account 1', status: 'completed', reaches: ['send_email'] },
      ],
    };
    expect(definitionOf(draftOf(test(definition)))).toEqual(definition);
  });

  it('keeps the steps a person tries, and nothing else beside them', () => {
    // regression: saving such a test emptied it.
    const stored = test({ checklist: ['Open a lead', 'Convert it'] });
    expect(isByHand(stored)).toBe(true);
    const draft = draftOf(stored);
    expect(draft.byHand).toBe(true);
    expect(definitionOf({ ...draft, todo: ' Open a lead \n\nConvert it\n' })).toEqual({ checklist: ['Open a lead', 'Convert it'] });
  });

  it('knows which records there are before a step, and finds a name nobody has', () => {
    const draft: TestDraft = {
      ...draftOf(null),
      start: [{ entity: 'account', name: 'Account 1', values: [] }],
      steps: [{ op: 'update', entity: 'account', name: 'Account 1', values: [] }, { op: 'create', entity: 'deal', name: 'Deal 1', values: [] }],
    };
    expect(recordsOf(draft, 1).map(({ name }) => name)).toEqual(['Account 1']);
    expect(recordsOf(draft).map(({ name }) => name)).toEqual(['Account 1', 'Deal 1']);
    expect([freshName('Account', draft), freshName('Order', draft)]).toEqual(['Account 2', 'Order 1']);
  });

  it('names the first thing that is missing', () => {
    const draft = { ...draftOf(null), name: 'A test' };
    expect(missingIn({ ...draft, name: ' ' })).toBe('name');
    expect(missingIn(draft)).toBe('checks');
    expect(missingIn({ ...draft, byHand: true })).toBe('todo');
    expect(missingIn({ ...draft, start: [{ entity: '', name: '', values: [] }] })).toBe('startType');
    expect(missingIn({ ...draft, steps: [{ op: 'update', entity: 'account', name: '', values: [] }] })).toBe('step');
    expect(missingIn({ ...draft, checks: [NEW_CHECK] })).toBe('check');
    expect(missingIn({ ...draft, checks: [{ ...NEW_CHECK, kind: 'error' }] })).toBeNull();
  });
});
