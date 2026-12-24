import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { GovernanceCoverageComponent } from './governance-coverage.component';

const COVERAGE = {
  domains_without_owner: [{ id: 'd-1', name: 'Finance' }],
  entities_without_domain: ['lead', 'campaign'],
  personal_attributes_without_policy: [{ entity: 'contact', attribute: 'email', classification: 'personal' }, { entity: 'contact', attribute: 'religion', classification: 'sensitive_special_category' }],
  policies_without_enforcement: [{ id: 'p-1', domain_id: 'd-2', name: 'Mask names' }],
  stewards_with_overdue_items: [{ user_id: 'u-1', overdue_items: 4 }],
  truncated: false,
};
const NOTHING = { domains_without_owner: [], entities_without_domain: [], personal_attributes_without_policy: [], policies_without_enforcement: [], stewards_with_overdue_items: [], truncated: false };
const DOMAINS = [{ id: 'd-2', name: 'Sales' }, { id: 'd-1', name: 'Finance' }];

describe('GovernanceCoverageComponent (L3-T7)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(gap?: string, coverage: unknown = COVERAGE, domains: unknown[] = DOMAINS) {
    const api = {
      get: vi.fn((path: string) => of(path === '/api/v1/admin/governance/coverage' ? coverage : { fields: [], relationships: [] })),
      getAllPages: vi.fn((path: string) => of(path === '/api/v1/admin/governance/domains' ? domains : [])),
      post: vi.fn((..._: unknown[]) => of<unknown>(null)),
    };
    TestBed.configureTestingModule({ providers: pageProviders(api) });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(GovernanceCoverageComponent);
    fixture.componentRef.setInput('gap', gap);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const rows = () => [...page.querySelectorAll('base-data-table tbody tr')].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    return { api, fixture, navigate, page, click, rows, settle };
  }

  it('counts every gap and opens the first one that has something in it', async () => {
    const { navigate, page, click, rows } = await open();
    expect([...page.querySelectorAll('[data-gap] .figure-value')].map(one => one.textContent)).toEqual(['1', '2', '2', '1', '1']);
    expect(page.querySelector('[aria-pressed="true"]')?.getAttribute('data-gap')).toBe('domains');
    expect(rows()).toEqual(['Finance']);
    expect(page.querySelector('tbody a')?.getAttribute('href')).toBe('/xrm/admin/governance-domains?id=d-1&tab=people');
    await click('[data-gap="types"]');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { gap: 'types' }, queryParamsHandling: 'merge' }));
  });

  it('names fields, policies and people, never their ids', async () => {
    expect((await open('personal')).rows()).toEqual([expect.stringContaining('governanceCoverage.personal'), expect.stringContaining('governanceCoverage.sensitive')]);
    TestBed.resetTestingModule();
    const policies = await open('policies');
    expect(policies.rows()[0]).toBe('Mask namesSales');
    expect(policies.page.querySelector('tbody a')?.getAttribute('href')).toBe('/xrm/admin/governance-domains?id=d-2&tab=policies');
    TestBed.resetTestingModule();
    expect((await open('stewards')).rows()[0]).toContain('name of u-1');
  });

  it('puts record types into a domain without leaving the page', async () => {
    const { api, fixture, page, click, settle } = await open('types');
    await click('[data-place="lead"]');
    const domain = page.querySelector<HTMLSelectElement>('[data-place-in]')!;
    expect([...domain.options].map(one => one.textContent)).toEqual(['', 'Finance', 'Sales']);
    const save = () => page.querySelector('#coverage-place')!.dispatchEvent(new Event('submit', { cancelable: true }));
    save();
    expect(api.post).not.toHaveBeenCalled();
    domain.value = 'd-2';
    domain.dispatchEvent(new Event('change'));
    fixture.debugElement.query(By.directive(TypesPickerComponent)).componentInstance.names.set(['lead', 'campaign']);
    api.post.mockReturnValueOnce(throwError(() => apiErrorOf(403, { error: 'forbidden', message: '…' }, null)));
    save();
    await settle();
    expect(page.querySelector('#coverage-place [role="alert"]')?.textContent).toContain('words for the error');
    save();
    await settle();
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/admin/governance/domains/d-2/entities', { entity_logicalnames: ['lead', 'campaign'] });
    expect(page.querySelector('[role="status"]')?.textContent).toContain('governanceCoverage.placed Sales');
    expect(api.get.mock.calls.filter(([path]) => path === '/api/v1/admin/governance/coverage')).toHaveLength(2);
  });

  it('leads to the first domain when there is none to choose', async () => {
    const { page, click } = await open('types', COVERAGE, []);
    await click('[data-place="lead"]');
    expect(page.querySelector('[data-testid="coverage-place"] a')?.getAttribute('href')).toBe('/xrm/admin/governance-domains');
    expect(page.querySelector('[data-place-save]')).toBeNull();
  });

  it('says that nothing is missing, and that a list goes on', async () => {
    const whole = await open(undefined, NOTHING);
    expect(whole.page.textContent).toContain('governanceCoverage.noneOf.domains');
    TestBed.resetTestingModule();
    const { page } = await open(undefined, { ...COVERAGE, entities_without_domain: Array.from({ length: 500 }, (_, at) => `type_${at}`), truncated: true });
    expect(page.querySelector('[data-gap="types"] .figure-value')?.textContent).toBe('500+');
    expect(page.querySelector('[data-truncated]')).not.toBeNull();
  });
});
