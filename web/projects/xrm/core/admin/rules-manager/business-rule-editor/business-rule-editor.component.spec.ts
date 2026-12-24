import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsavedWork } from '@attome/base';
import { AdminService, BusinessRule, BusinessRulesService, EntityMeta } from '@attome/xrm/core/admin/data';
import { pageProviders } from '../../../../testing/page-providers';
import { BusinessRuleEditorComponent } from './business-rule-editor.component';

const ENTITIES = [{ id: 'e1', logicalname: 'deal', name: 'Deal' }, { id: 'e2', logicalname: 'lead', name: 'Lead' }] as unknown as EntityMeta[];
const ATTRIBUTES = [
  { logicalname: 'status', name: 'Status', field_type: 'choice', options: { choices: ['open', 'closed'] }, is_active: true, is_sensitive: false },
  { logicalname: 'amount', name: 'Amount', field_type: 'number', options: null, is_active: true, is_sensitive: true },
  { logicalname: 'total', name: 'Total', field_type: 'formula', options: { result_type: 'number' }, is_active: true, is_sensitive: false },
  { logicalname: 'old', name: 'Old', field_type: 'text', options: null, is_active: false, is_sensitive: false },
];

function rule(over: Partial<BusinessRule> = {}): BusinessRule {
  return {
    id: 'r1', entity_logicalname: 'deal', name: 'closed_lock', kind: 'business', display_name: 'Closed deals', description: null, applies_to: 'all', roles: [],
    condition: { field: 'status', op: 'eq', value: 'closed' }, policies: [{ type: 'disabled', field: 'amount' }], target_field: null, expression: null, message: null,
    severity: 'error', is_active: true, display_order: 0, version: 1, row_version: 4, owner_layer: 'project', disabled_reason: null, applies_to_nobody: false,
    load_error: null, warnings: [{ code: 'required_field_locked', field: 'amount', message: 'amount is required' }], ...over,
  };
}

describe('BusinessRuleEditorComponent', () => {
  let service: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    service = {
      create: vi.fn().mockReturnValue(of(rule({ id: 'r9', row_version: 1, warnings: [] }))),
      update: vi.fn().mockReturnValue(of(rule({ row_version: 5, warnings: [] }))),
      publish: vi.fn().mockImplementation(() => of(rule({ row_version: 6, version: 2, warnings: [] }))),
      validate: vi.fn().mockReturnValue(of({ valid: false, issues: [{ path: 'condition.value', code: 'value_type', message: 'bad' }, { path: 'policies[0].field', code: 'x', message: 'gone' }], warnings: [] })),
      get: vi.fn().mockReturnValue(of(rule({ row_version: 7, display_name: 'Changed by somebody' }))),
      test: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [BusinessRuleEditorComponent],
      providers: [
        ...pageProviders({ get: () => of({ items: [], total: 0 }), post: () => of({}) }),
        { provide: BusinessRulesService, useValue: service },
        { provide: AdminService, useValue: { listEntities: () => of(ENTITIES), getEntity: () => of({ id: 'e1', logicalname: 'deal', attributes: ATTRIBUTES }) } },
      ],
    });
  });

  function render(given: BusinessRule | null) {
    const fixture = TestBed.createComponent(BusinessRuleEditorComponent);
    fixture.componentRef.setInput('rule', given);
    fixture.componentRef.setInput('entities', ENTITIES);
    fixture.componentRef.setInput('staffRoles', [{ id: 's1', name: 'Sales', portal: null }]);
    fixture.componentRef.setInput('portalRoles', [{ id: 'p1', name: 'Guest', portal: 'Shop' }]);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const saved: BusinessRule[] = [];
    fixture.componentInstance.saved.subscribe(one => saved.push(one));
    return { fixture, page: fixture.componentInstance, el, saved, mark: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  }

  it('shows the rule and what to watch out for, by the names of the fields', () => {
    const { page, el, mark } = render(rule());
    expect(page.draft().condition).toEqual({ all: [{ field: 'status', op: 'eq', value: 'closed' }] });
    expect(el.querySelector('h1')?.textContent).toContain('Closed deals');
    expect(mark('rule-warnings')?.textContent).toContain('businessRules.warning.required_field_locked');
    expect(mark('rule-warnings')?.textContent).toContain('Amount');
    expect(page.fields().map(field => field.name)).toEqual(['status', 'amount', 'total']);
  });

  it('saves only a change, and then keeps this version of the rule', () => {
    const { page, saved, mark, fixture } = render(rule());
    expect(mark('rule-save')?.hasAttribute('disabled')).toBe(true);
    page.patch({ display_name: 'Closed' });
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    page.save();
    expect(service['update']).toHaveBeenCalledWith('r1', expect.objectContaining({ kind: 'business', display_name: 'Closed', applies_to: 'all', policies: [{ type: 'disabled', field: 'amount' }] }), 4);
    expect(service['publish']).toHaveBeenCalledWith('r1');
    fixture.detectChanges();
    expect(saved.map(one => one.version)).toEqual([2]);
    expect(mark('rule-done')?.textContent).toContain('businessRules.rule.saved');
    expect(page.dirty()).toBe(false);
  });

  it('says so when the rule applies but its version was not kept', () => {
    service['publish'].mockReturnValue(throwError(() => ({ kind: 'internal' })));
    const { page, saved, mark, fixture } = render(rule());
    page.patch({ display_name: 'Closed' });
    page.save();
    fixture.detectChanges();
    expect(saved).toHaveLength(1);
    expect(mark('rule-done')?.textContent).toContain('businessRules.rule.notKept words for the error');
  });

  it('offers to read the rule again when somebody else changed it', () => {
    service['update'].mockReturnValue(throwError(() => ({ kind: 'version_conflict', status: 409, message: '' })));
    const { page, mark, fixture } = render(rule());
    page.patch({ display_name: 'Closed' });
    page.save();
    fixture.detectChanges();
    mark('rule-conflict')?.querySelector('button')?.click();
    fixture.detectChanges();
    expect(page.draft().display_name).toBe('Changed by somebody');
    expect(mark('rule-conflict')).toBeNull();
  });

  it('names the places of the faults, not their paths', () => {
    const { page, mark, fixture } = render(rule());
    page.check();
    fixture.detectChanges();
    const words = mark('rule-issues')?.textContent;
    expect(words).toContain('businessRules.place.condition');
    expect(words).toContain('businessRules.place.effect 1');
    expect(words).not.toContain('policies[0]');
    expect(mark('rule-effects')?.querySelector('li')?.hasAttribute('data-wrong')).toBe(true);
  });

  it('reads the faults of a refused save', () => {
    service['update'].mockReturnValue(throwError(() => ({ kind: 'validation', status: 422, message: 'condition.all[0].value: is missing' })));
    const { page, mark, fixture } = render(rule());
    page.patch({ display_name: 'Closed' });
    page.save();
    fixture.detectChanges();
    expect(mark('rule-issues')?.textContent).toContain('is missing');
  });

  it('makes a new rule with an API name that follows its name', () => {
    const { page, mark, fixture, saved } = render(null);
    page.setEntity('deal');
    fixture.detectChanges();
    const name = mark('rule-name') as HTMLInputElement;
    name.value = 'Closed deals stay closed';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.draft().name).toBe('closed_deals_stay_closed');
    expect(page.ready()).toBe(false);
    page.add('disabled');
    fixture.detectChanges();
    expect(page.ready()).toBe(true);
    page.save();
    expect(service['create']).toHaveBeenCalledWith(expect.objectContaining({ entity: 'deal', name: 'closed_deals_stay_closed', policies: [{ type: 'disabled', field: 'status' }] }));
    expect(saved).toHaveLength(1);
  });

  it('keeps an API name somebody wrote', () => {
    const { page, mark, fixture } = render(null);
    for (const [id, value] of [['rule-api-name', 'my_own'], ['rule-name', 'Closed deals']]) {
      const box = mark(id) as HTMLInputElement;
      box.value = value;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    }
    expect(page.draft()).toMatchObject({ name: 'my_own', display_name: 'Closed deals' });
  });

  it('begins without conditions and effects for another record type', () => {
    const { page } = render(null);
    page.setEntity('deal');
    page.patch({ condition: { all: [{ field: 'status', op: 'eq', value: 'open' }] } });
    page.setEntity('lead');
    expect(page.draft()).toMatchObject({ entity: 'lead', condition: { all: [] }, policies: [] });
  });

  // regression: the editor knew four of the eight effects and showed the others as "Hide field".
  it('shows every kind of effect as what it is', () => {
    const { el } = render(rule({
      policies: [
        { type: 'required', field: 'amount' }, { type: 'allowed_values', field: 'status', value: ['open'] }, { type: 'add_tag', value: 'vip' }, { type: 'remove_tag', value: 'new' },
      ],
    }));
    expect([...el.querySelectorAll('[data-effect] strong')].map(one => one.textContent)).toEqual([
      'businessRules.then.types.required', 'businessRules.then.types.allowed_values', 'businessRules.then.types.add_tag', 'businessRules.then.types.remove_tag',
    ]);
    const limited = el.querySelector('[data-effect=allowed_values]');
    expect([...(limited?.querySelectorAll<HTMLInputElement>('input[type=checkbox]') ?? [])].map(box => box.checked)).toEqual([true, false]);
    expect(el.querySelector<HTMLInputElement>('[data-effect=add_tag] input')?.value).toBe('vip');
  });

  it('sets no worked-out field and limits only a field with choices', () => {
    const { page } = render(rule({ policies: [] }));
    page.add('set_value');
    page.add('allowed_values');
    expect(page.draft().policies).toEqual([{ type: 'set_value', field: 'status' }, { type: 'allowed_values', field: 'status', value: [] }]);
  });

  it('refuses to lock a field while a formula decides', () => {
    const { page, mark, fixture } = render(rule());
    page.patch({ condition: { all: [{ expression: 'amount > 1' }] } });
    fixture.detectChanges();
    expect(page.missing()).toEqual(['businessRules.issue.lockWithFormula']);
    expect(page.ready()).toBe(false);
    expect(mark('rule-missing')).not.toBeNull();
  });

  it('wants a role when only some roles are meant', () => {
    const { page, el, fixture } = render(rule());
    page.patch({ applies_to: 'roles' });
    fixture.detectChanges();
    expect(page.missing()).toEqual(['businessRules.issue.noRoles']);
    el.querySelector<HTMLInputElement>('.roles input[value=p1]')?.click();
    expect(page.draft().portal_role_ids).toEqual(['p1']);
    expect(page.missing()).toEqual([]);
  });

  it('opens a rule that is one formula with that formula alone', () => {
    const { page, mark } = render(rule({ kind: 'routing', condition: null, policies: [], expression: 'priority == "high"' }));
    expect(page.formula()?.expression).toBe('priority == "high"');
    expect(mark('rule-formula')).not.toBeNull();
    expect(mark('rule-effects')).toBeNull();
    expect(mark('rule-check')).toBeNull();
    page.patch({ is_active: false });
    page.save();
    expect(service['update']).toHaveBeenCalledWith('r1', { target_field: null, expression: 'priority == "high"', message: null, severity: 'error', is_active: false, display_order: 0 }, 4);
  });
});
