import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessRule, BusinessRulesService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { pageProviders } from '../../../../testing/page-providers';
import { RuleTrialComponent } from './rule-trial.component';

const RULE = {
  id: 'r1', entity_logicalname: 'deal', name: 'n', policies: [
    { type: 'disabled', field: 'amount' }, { type: 'error', field: 'status', message: 'No' }, { type: 'add_tag', value: 'vip' }, { type: 'set_value', field: 'status', value: 'closed' },
  ],
} as unknown as BusinessRule;
const FIELDS = [{ name: 'amount', label: 'Amount', kind: 'number' as const, choices: [] }, { name: 'status', label: 'Status', kind: 'choice' as const, choices: ['open'] }];
const ANSWER = { applies: true, condition: 'true', error: null, errors: [], locks: [], policies_fired: [], set_values: {}, trace: [] };

describe('RuleTrialComponent', () => {
  const test = vi.fn();
  const get = vi.fn();

  beforeEach(() => {
    test.mockReset().mockReturnValue(of(ANSWER));
    get.mockReset().mockReturnValue(of({ data: { amount: 5 } }));
    TestBed.configureTestingModule({
      imports: [RuleTrialComponent],
      providers: [
        ...pageProviders({ get: () => of({ items: [], total: 0 }) }),
        { provide: BusinessRulesService, useValue: { test } }, { provide: EntityService, useValue: { get } },
      ],
    });
  });

  function render(rule: BusinessRule | null = RULE) {
    const fixture = TestBed.createComponent(RuleTrialComponent);
    fixture.componentRef.setInput('rule', rule);
    fixture.componentRef.setInput('fields', FIELDS);
    fixture.componentRef.setInput('staffRoles', [{ id: 's1', name: 'Sales', portal: null }]);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, page: fixture.componentInstance, el, mark: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  }

  it('wants the rule saved first', () => {
    const { el, mark } = render(null);
    expect(el.textContent).toContain('businessRules.trial.unsaved');
    expect(mark('trial-run')).toBeNull();
  });

  it('tries the rule on the values of a record', () => {
    const { page, mark } = render();
    page.read('d-1');
    expect(get).toHaveBeenCalledWith('deal', 'd-1');
    mark('trial-run')?.click();
    expect(test).toHaveBeenCalledWith('r1', { record: { amount: 5 } });
  });

  it('tries it for whom it is asked', () => {
    const { page, fixture, el } = render();
    page.who.set('integration');
    fixture.detectChanges();
    el.querySelector<HTMLInputElement>('input[value=s1]')?.click();
    page.run();
    page.who.set('system');
    page.run();
    expect(test.mock.calls.map(call => call[1])).toEqual([{ record: {}, as: { role_ids: ['s1'], interactive: false } }, { record: {}, as: { system: true } }]);
  });

  it('says in words what would happen', () => {
    test.mockReturnValue(of({ ...ANSWER, policies_fired: [0, 1, 2, 3], errors: [{ field: 'status', message: 'No', severity: 'error' }], set_values: { status: 'closed' } }));
    const { page, fixture, mark } = render();
    page.run();
    fixture.detectChanges();
    expect([...(mark('trial-result')?.querySelectorAll('li') ?? [])].map(line => line.textContent)).toEqual([
      'businessRules.then.did.disabled Amount', 'businessRules.then.did.add_tag vip', 'businessRules.then.did.errorOn Status: No', 'businessRules.trial.set Status closed',
    ]);
  });

  it('says when nothing happens, and forgets it with the next version', () => {
    const { page, fixture, mark } = render();
    page.run();
    fixture.detectChanges();
    expect(mark('trial-result')?.textContent).toContain('businessRules.trial.nothing');
    fixture.componentRef.setInput('rule', { ...RULE });
    fixture.detectChanges();
    expect(mark('trial-result')).toBeNull();
  });

  it('names what is wrong with the values, and a failure', () => {
    const { page, fixture, el } = render();
    page.values.set('[1]');
    page.run();
    fixture.detectChanges();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('businessRules.trial.notValues');
    expect(test).not.toHaveBeenCalled();
    page.values.set('{}');
    test.mockReturnValue(throwError(() => ({ kind: 'internal' })));
    page.run();
    fixture.detectChanges();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('words for the error');
  });
});
