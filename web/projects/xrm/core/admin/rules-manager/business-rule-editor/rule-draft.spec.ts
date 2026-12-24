import { describe, expect, it } from 'vitest';
import type { BusinessRule } from '@attome/xrm/core/admin/data';
import { bodyOf, cleanPolicy, draftOf, formulaOf, formulaPatch, issuesIn } from './rule-draft';

const RULE = {
  id: 'r1', entity_logicalname: 'deal', name: 'closed_lock', kind: 'business', display_name: 'Closed deals', description: null, applies_to: 'roles',
  roles: [
    { id: 'a', name: 'Sales', portal_role: false, portal: null, live: true }, { id: 'b', name: 'Gone', portal_role: false, portal: null, live: false },
    { id: 'c', name: 'Guest', portal_role: true, portal: 'Shop', live: true },
  ],
  condition: { field: 'status', op: 'eq', value: 'closed' }, policies: [{ type: 'disabled', field: 'amount' }], target_field: null, expression: null, message: null,
  severity: 'error', is_active: true, display_order: 3, version: 1, row_version: 4, owner_layer: 'project', disabled_reason: null, applies_to_nobody: false, load_error: null, warnings: [],
} as unknown as BusinessRule;

describe('a rule while it is written', () => {
  it('puts a single condition into a group and leaves out roles that are gone', () => {
    const draft = draftOf(RULE);
    expect(draft.condition).toEqual({ all: [RULE.condition] });
    expect([draft.role_ids, draft.portal_role_ids]).toEqual([['a'], ['c']]);
    expect(draftOf(null)).toMatchObject({ entity: '', condition: { all: [] }, policies: [], is_active: true, applies_to: 'all' });
  });

  it('sends no role with a rule for everybody', () => {
    expect(bodyOf({ ...draftOf(RULE), applies_to: 'all' })).toMatchObject({ entity: 'deal', name: 'closed_lock', kind: 'business', role_ids: [], portal_role_ids: [], display_order: 3 });
  });

  it('knows the rules that are one formula', () => {
    expect(formulaOf(RULE)).toBeNull();
    const formula = formulaOf({ ...RULE, kind: 'routing', expression: 'priority == "high"', target_field: null, message: null });
    expect(formula).toEqual({ target_field: '', expression: 'priority == "high"', message: '', severity: 'error' });
    expect(formula && formulaPatch(formula, draftOf(RULE))).toEqual({
      target_field: null, expression: 'priority == "high"', message: null, severity: 'error', is_active: true, display_order: 3,
    });
  });
});

describe('cleanPolicy', () => {
  it('sends only what a kind of effect uses', () => {
    expect(cleanPolicy({ type: 'hidden', field: 'a', message: 'x' })).toEqual({ type: 'hidden', field: 'a' });
    expect(cleanPolicy({ type: 'set_value', field: 'a', value: 1, expression: 'b' })).toEqual({ type: 'set_value', field: 'a', mode: 'always', expression: 'b' });
    expect(cleanPolicy({ type: 'error', message: ' m ' })).toEqual({ type: 'error', message: 'm', severity: 'error' });
  });

  // regression: these four were shown as "Hide field" and lost what they held when the rule was saved.
  it('keeps the values of a field that is asked for, limited or tagged', () => {
    expect(cleanPolicy({ type: 'required', field: 'a', message: ' Say why ' })).toEqual({ type: 'required', field: 'a', message: 'Say why' });
    expect(cleanPolicy({ type: 'allowed_values', field: 'a', value: ['open'] })).toEqual({ type: 'allowed_values', field: 'a', value: ['open'] });
    expect(cleanPolicy({ type: 'add_tag', field: 'a', value: ' vip ' })).toEqual({ type: 'add_tag', value: 'vip' });
    expect(cleanPolicy({ type: 'remove_tag', value: 'vip' })).toEqual({ type: 'remove_tag', value: 'vip' });
  });
});

describe('issuesIn', () => {
  it('reads the faults out of a refused save', () => {
    expect(issuesIn('condition.all[0].op: gt does not fit; policies[1].field: no such field; If-Match: x')).toEqual([
      { path: 'condition.all[0].op', code: 'invalid', message: 'gt does not fit' }, { path: 'policies[1].field', code: 'invalid', message: 'no such field' },
    ]);
    expect(issuesIn('something else went wrong')).toEqual([]);
  });
});
