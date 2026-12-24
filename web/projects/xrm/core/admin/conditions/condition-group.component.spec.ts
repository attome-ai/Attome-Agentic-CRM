import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConditionLeaf } from '@attome/xrm/core/admin/data';
import { pageProviders } from '../../../testing/page-providers';
import type { RuleField } from './rule-value.component';
import { ConditionGroup, ConditionGroupComponent, MAX_CONDITION_DEPTH } from './condition-group.component';

const FIELDS: RuleField[] = [
  { name: 'amount', label: 'Amount', kind: 'number', choices: [] },
  { name: 'is_vip', label: 'VIP', kind: 'bool', choices: [] },
  { name: 'status', label: 'Status', kind: 'choice', choices: ['open', 'closed'] },
];

describe('ConditionGroupComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({
    imports: [ConditionGroupComponent], providers: pageProviders({ get: () => of({}), post: () => of({}) }),
  }));

  function render(group: ConditionGroup, depth = 1, issuePaths: string[] = []) {
    const fixture = TestBed.createComponent(ConditionGroupComponent);
    fixture.componentRef.setInput('group', group);
    fixture.componentRef.setInput('fields', FIELDS);
    fixture.componentRef.setInput('depth', depth);
    fixture.componentRef.setInput('issuePaths', issuePaths);
    fixture.detectChanges();
    const sent: ConditionGroup[] = [];
    fixture.componentInstance.groupChange.subscribe(one => sent.push(one));
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, sent };
  }

  it('offers only the comparisons a field knows', () => {
    const { page, el } = render({ all: [{ field: 'is_vip', op: 'eq', value: true }] });
    expect(page.opsFor({ field: 'amount', op: 'eq' })).toContain('gt');
    expect(page.opsFor({ field: 'status', op: 'eq' })).not.toContain('gt');
    expect([...el.querySelectorAll<HTMLOptionElement>('[data-part=operator] option')].map(option => option.value)).toEqual(['eq', 'is_empty', 'is_not_empty']);
  });

  it('says "always" while there is no condition', () => {
    expect(render({ all: [] }).el.textContent).toContain('conditions.always');
  });

  it('asks how conditions work together once there are two', () => {
    const one: ConditionLeaf = { field: 'amount', op: 'gt', value: 5 };
    expect(render({ all: [one] }).el.querySelector('[data-match]')).toBeNull();
    const { el, sent } = render({ all: [one, { field: 'is_vip', op: 'eq', value: true }] });
    expect(el.querySelector('[data-match=all]')?.getAttribute('aria-pressed')).toBe('true');
    el.querySelector<HTMLElement>('[data-match=any]')?.click();
    expect(sent).toEqual([{ any: [one, { field: 'is_vip', op: 'eq', value: true }] }]);
  });

  it('adds a condition, a group and a formula', () => {
    const { el, sent } = render({ all: [] });
    for (const what of ['condition', 'group', 'formula']) el.querySelector<HTMLElement>(`[data-add=${what}]`)?.click();
    expect(sent).toEqual([{ all: [{ field: 'amount', op: 'eq' }] }, { all: [{ any: [{ field: 'amount', op: 'eq' }] }] }, { all: [{ expression: '' }] }]);
  });

  it('begins the comparison and the value anew for another field', () => {
    const leaf: ConditionLeaf = { field: 'amount', op: 'gt', value: 5 };
    const { page, sent } = render({ all: [leaf] });
    page.setField(0, leaf, 'status');
    page.setField(0, leaf, 'is_vip');
    expect(sent).toEqual([{ all: [{ field: 'status', op: 'eq' }] }, { all: [{ field: 'is_vip', op: 'eq', value: true }] }]);
  });

  it('keeps the value while it fits the comparison', () => {
    const leaf: ConditionLeaf = { field: 'amount', op: 'gt', value: 5 };
    const { page, sent } = render({ all: [leaf] });
    for (const op of ['lt', 'in', 'is_empty'] as const) page.setOp(0, leaf, op);
    expect(sent).toEqual([{ all: [{ field: 'amount', op: 'lt', value: 5 }] }, { all: [{ field: 'amount', op: 'in' }] }, { all: [{ field: 'amount', op: 'is_empty' }] }]);
  });

  it('marks the condition a fault names', () => {
    const { el } = render({ all: [{ field: 'amount', op: 'gt' }, { field: 'status', op: 'eq', value: 'open' }] }, 1, ['condition.all[0].value']);
    expect([...el.querySelectorAll('li')].map(line => line.hasAttribute('data-wrong'))).toEqual([true, false]);
  });

  it('keeps a condition on a field that is gone, by its API name', () => {
    const { el } = render({ all: [{ field: 'old_region', op: 'eq', value: 'x' }] });
    expect(el.querySelector<HTMLSelectElement>('[data-part=field]')?.value).toBe('old_region');
  });

  it('changes and takes out a group inside', () => {
    const { el, sent } = render({ all: [{ any: [{ field: 'amount', op: 'gt', value: 5 }] }] });
    el.querySelector<HTMLElement>('.nested [data-match=all]')?.click();
    el.querySelector<HTMLElement>('.nested [aria-label="conditions.removeGroup"]')?.click();
    expect(sent).toEqual([{ all: [{ all: [{ field: 'amount', op: 'gt', value: 5 }] }] }, { all: [] }]);
  });

  it('offers no group below the deepest one', () => {
    const { page, el } = render({ all: [] }, MAX_CONDITION_DEPTH);
    expect(page.canNest()).toBe(false);
    expect(el.querySelector('[data-add=group]')).toBeNull();
  });
});
