import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { PeoplePickerComponent, TypePickerComponent, TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { domainTree, targetParts, withParts } from './domain-words';
import type { DataDomain } from './domains.service';
import { GovernanceDomainsComponent } from './governance-domains.component';

const domain = (id: string, name: string, parent_ref: string | null = null, over: Partial<DataDomain> = {}): DataDomain => ({
  id, name, description: null, parent_ref, governed_change: false, owners: [], stewards: [], entities: 0, row_version: 3, owner_layer: 'project', ...over,
});
const CUSTOMERS = domain('c', 'Customers', null, { description: 'People and companies we sell to.', owners: ['u-1'], stewards: ['u-2'], entities: 2 });
const KYC = domain('k', 'KYC', 'c');
const DOMAINS = [KYC, domain('f', 'Finance'), CUSTOMERS, domain('a', 'Accounts', 'c'), domain('x', 'Orphan', 'gone')];
const POLICY = {
  id: 'p-1', domain_ref: 'c', name_en: 'Keep contacts two years', name_ar: 'الاحتفاظ سنتين', body_en: 'Delete them after that.', body_ar: null, version: 2, row_version: 5,
  enforcements: [{ kind: 'retention', target_ref: 'contact' }, { kind: 'attribute_security', target_ref: 'contact.email' }],
};
const LOOSE = { ...POLICY, id: 'p-2', name_en: 'Mask names', name_ar: null, version: 1, enforcements: [] };
const REPORT = {
  entities: [{ id: 't-1', logicalname: 'contact', name: 'Contact', personal_attributes: 4, is_master: false }, { id: 't-2', logicalname: 'lead', name: 'Lead', personal_attributes: 2, is_master: true }],
  classification_breakdown: { general: 30, personal: 5, sensitive_special_category: 1 },
  legal_holds: [{ id: 'h-1', entity_logicalname: 'contact', record_id: null, matter_reference: 'Case 7', placed_at: '2026-04-01T08:00:00Z', released_at: null }],
  dsr_requests: [{ id: 'd-1', subject_reference: 'sara@example.com', request_type: 'erasure', status: 'fulfilled', requested_at: '2026-04-02T08:00:00Z', fulfilled_at: '2026-04-05T08:00:00Z' }],
};
const SCORE = { quality_average: 87.5, open_items: 6, overdue_items: 2, open_exceptions: 1, policies: 2, enforced_policies: 1 };

describe('domains as a tree (L3-T7)', () => {
  it('puts the parts under their domain, by name, and one whose parent is gone beside them', () => {
    expect(domainTree(DOMAINS).map(one => `${one.depth}:${one.name}`)).toEqual(['0:Customers', '1:Accounts', '1:KYC', '0:Finance', '0:Orphan']);
  });

  it('survives a domain that leads back to itself', () => {
    expect(domainTree([domain('p', 'P', 'q'), domain('q', 'Q', 'p')]).map(one => `${one.depth}:${one.name}`)).toEqual(['0:P', '1:Q']);
  });

  it('knows everything under a domain', () => {
    expect([...withParts(CUSTOMERS, DOMAINS)].sort()).toEqual(['a', 'c', 'k']);
    expect([...withParts(KYC, DOMAINS)]).toEqual(['k']);
  });

  it('reads what a policy names, and leaves alone what is neither a record type nor a field', () => {
    expect(targetParts('contact')).toEqual({ type: 'contact', field: '' });
    expect(targetParts('contact.email')).toEqual({ type: 'contact', field: 'email' });
    expect(targetParts('EU region')).toEqual({ type: 'EU region', field: '' });
  });
});

describe('GovernanceDomainsComponent (L3-T7)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(id?: string, tab?: string, over: Record<string, unknown> = {}) {
    const answers: Record<string, unknown> = {
      '/api/v1/admin/governance/domains/c/roles': { items: [{ user_id: 'u-2', role: 'steward' }, { user_id: 'u-1', role: 'owner' }] },
      '/api/v1/admin/governance/domains/c/report': REPORT,
      '/api/v1/admin/governance/domains/c/scorecard': SCORE,
      '/api/v1/admin/governance/policies': { items: [POLICY, LOOSE] },
      '/api/v1/admin/governance/policies/p-1/exceptions': { items: [{ id: 'e-1', target_ref: 'contact.email', reason: 'Old archive', status: 'approved', expires_at: null, requested_by: 'u-3' }] },
      '/api/v1/admin/governance/domains': DOMAINS,
      ...over,
    };
    const api = {
      get: vi.fn((path: string, _query?: unknown) => of(answers[path] ?? { items: [], fields: [], relationships: [] })),
      getAllPages: vi.fn((path: string) => of(answers[path] ?? [])),
      post: vi.fn((..._: unknown[]) => of<unknown>(CUSTOMERS)), put: vi.fn((..._: unknown[]) => of<unknown>({})), patch: vi.fn((..._: unknown[]) => of<unknown>(CUSTOMERS)), delete: vi.fn((..._: unknown[]) => of<unknown>(null)),
    };
    const confirm = vi.fn(async (_: { message: string }) => true);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(GovernanceDomainsComponent);
    fixture.componentRef.setInput('id', id);
    fixture.componentRef.setInput('tab', tab);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const click = async (selector: string): Promise<void> => { document.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const type = async (selector: string, value: string): Promise<void> => {
      const field = page.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event(field.tagName === 'SELECT' || field.type === 'date' ? 'change' : 'input'));
      await settle();
    };
    const submit = async (form: string): Promise<void> => { page.querySelector(form)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    const rows = (table: string): string[] => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    return { api, confirm, fixture, navigate, page, click, type, submit, rows, settle };
  }

  it('lists the domains with their people, the parts further in, and says where nobody answers', async () => {
    const { page, rows } = await open();
    const [customers, accounts] = rows('domains');
    expect(customers).toContain('Customers');
    expect(customers).toContain('name of u-1');
    expect(customers).toContain('name of u-2');
    expect(accounts).toContain('governanceDomains.nobody');
    const indent = (row: number) => page.querySelector<HTMLElement>(`[data-testid="domains"] tbody tr:nth-child(${row}) .cell-body`)!.style.paddingInlineStart;
    expect([indent(1), indent(2)]).toEqual(['', '1.25rem']);
    expect(page.querySelector('[data-testid="domains"] tbody a')?.getAttribute('href')).toBe('/xrm/admin/governance-domains?id=c');
  });

  it('starts the first domain from the empty list, and opens it', async () => {
    const { api, navigate, page, click, type, submit } = await open(undefined, undefined, { '/api/v1/admin/governance/domains': [] });
    expect(page.querySelectorAll('[data-new]')).toHaveLength(1);
    await click('[data-new]');
    expect(page.querySelector('[data-domain-parent]')).toBeNull();
    await type('[data-domain-name]', ' Customers ');
    await submit('#domain-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/domains', { name: 'Customers', description: '', parent_ref: null });
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/governance-domains'], { queryParams: { id: 'c' } });
  });

  it('changes a domain, never offering it or its parts as the domain it belongs to', async () => {
    const { api, page, click, type, submit } = await open('c');
    await click('[data-edit]');
    expect([...page.querySelectorAll('[data-domain-parent] option')].map(one => one.textContent)).toEqual(['governanceDomains.noParent', 'Finance', 'Orphan']);
    await type('[data-domain-parent]', 'f');
    await submit('#domain-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/domains/c', { name: 'Customers', description: 'People and companies we sell to.', parent_ref: 'f', row_version: 3 });
  });

  it('says in its own words that a name is taken, and in the server\'s kind of words that somebody was faster', async () => {
    const { api, page, click, type, submit } = await open('c');
    await click('[data-edit]');
    await type('[data-domain-name]', 'Finance');
    api.patch.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'conflict', message: '…' }, null)));
    await submit('#domain-form');
    expect(page.querySelector('#domain-form [role="alert"]')?.textContent).toContain('governanceDomains.nameUsed');
    api.patch.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: '…' }, null)));
    await submit('#domain-form');
    expect(page.querySelector('#domain-form [role="alert"]')?.textContent).toContain('words for the error');
  });

  it('shows how a domain is doing, and leads to its parts', async () => {
    const { page } = await open('c');
    const figure = (key: string) => (page.querySelector(`[data-figure="${key}"]`)?.textContent ?? '').replace(/\s+/g, ' ');
    expect(figure('quality')).toContain('88%');
    expect(figure('waiting')).toContain('6');
    expect(figure('waiting')).toContain('governanceDomains.figure.waitingNote 2 2');
    expect(figure('personal')).toContain('6');
    expect(figure('policies')).toContain('governanceDomains.figure.policiesNote 2 1');
    expect([...page.querySelectorAll('[data-parts] a')].map(one => one.textContent)).toEqual(['KYC', 'Accounts']);
  });

  it('names the people with their part, whoever answers first, and adds two at once', async () => {
    const { api, fixture, page, click, rows, submit, settle } = await open('c');
    const [owner, steward] = rows('domain-people');
    expect(owner).toContain('name of u-1');
    expect(owner).toContain('governanceDomains.part.owner');
    expect(steward).toContain('name of u-2');
    await click('[data-add-people]');
    expect(page.querySelector<HTMLInputElement>('[data-part="deputy"] input')!.checked).toBe(true);
    await click('[data-part="custodian"] input');
    expect(page.querySelector<HTMLButtonElement>('[data-people-save]')!.disabled).toBe(true);
    fixture.debugElement.query(By.directive(PeoplePickerComponent)).componentInstance.ids.set(['u-5', 'u-6']);
    await settle();
    await submit('#domain-people-form');
    expect(api.put.mock.calls).toEqual(['u-5', 'u-6'].map(user_id => ['/api/v1/admin/governance/domains/c/roles', { user_id, role: 'custodian' }]));
    expect(page.querySelector('#domain-people-form')).toBeNull();
  });

  it('warns before the last person who could approve is removed', async () => {
    const { api, confirm, click } = await open('c', 'people', {
      '/api/v1/admin/governance/domains': [{ ...CUSTOMERS, governed_change: true, stewards: [] }],
      '/api/v1/admin/governance/domains/c/roles': { items: [{ user_id: 'u-1', role: 'owner' }] },
    });
    await click('[data-take-off="owner-u-1"]');
    expect(confirm.mock.calls[0][0].message).toBe('governanceDomains.takeOffLast');
    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/governance/domains/c/roles');
  });

  it('lists the record types with their personal fields and takes one out', async () => {
    const { api, page, click, rows } = await open('c', 'types');
    const [contact, lead] = rows('domain-types');
    expect(contact).toContain('contact4ui.no');
    expect(contact).toContain('governanceDomains.masterOn');
    expect(lead).toContain('lead2ui.yes');
    expect(page.querySelector('[data-testid="domain-types"] tbody a')?.getAttribute('href')).toBe('/xrm/admin/entity-settings?entity=contact');
    await click('[data-take-out="contact"]');
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/domains/c/entities/contact');
  });

  it('uses a record type as master data after asking, and stops', async () => {
    const { api, confirm, click } = await open('c', 'types');
    await click('[data-master="contact"]');
    expect(confirm.mock.calls[0][0].message).toBe('governanceDomains.masterOnText');
    expect(api.patch).toHaveBeenLastCalledWith('/api/v1/admin/entities/t-1', { master_data: { is_master: true, hub_style: null } });
    await click('[data-master="lead"]');
    expect(confirm.mock.calls[1][0].message).toBe('governanceDomains.masterOffText');
    expect(api.patch).toHaveBeenLastCalledWith('/api/v1/admin/entities/t-2', { master_data: { is_master: false, hub_style: null } });
  });

  it('adds several record types at once, and offers none of the platform’s own', async () => {
    const type = (logicalname: string, owner_layer: string) => ({ id: logicalname, logicalname, name: logicalname, owner_layer });
    const { api, fixture, click, submit, settle } = await open('c', 'types', {
      '/api/v1/admin/entities': [type('activity', 'platform'), type('invoice', 'project'), type('payment', 'project')],
    });
    await click('[data-add-types]');
    const picker = fixture.debugElement.query(By.directive(TypesPickerComponent));
    expect(picker.query(By.directive(TypePickerComponent)).componentInstance.options().map((one: { value: string }) => one.value)).toEqual(['invoice', 'payment']);
    picker.query(By.directive(TypePickerComponent)).triggerEventHandler('chosen', { value: 'invoice', label: 'Invoice' });
    picker.query(By.directive(TypePickerComponent)).triggerEventHandler('chosen', { value: 'payment', label: 'Payment' });
    picker.query(By.directive(TypePickerComponent)).triggerEventHandler('chosen', { value: 'invoice', label: 'Invoice' });
    await settle();
    expect([...picker.nativeElement.querySelectorAll('.chip')].map((chip: HTMLElement) => chip.textContent?.trim())).toEqual(['invoice', 'payment']);
    await submit('#domain-types-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/domains/c/entities', { entity_logicalnames: ['invoice', 'payment'] });
  });

  it('switches approval of changes on at once, but only where somebody can approve', async () => {
    const { api, click } = await open('c', 'types');
    await click('[data-approval]');
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/domains/c/governed-change', { governed_change: true });
    TestBed.resetTestingModule();
    document.body.innerHTML = '';
    const { page } = await open('k', 'types');
    expect(page.querySelector<HTMLInputElement>('[data-approval]')!.disabled).toBe(true);
    expect(page.textContent).toContain('governanceDomains.approvalNobody');
  });

  it('lists the policies with what makes sure of them, and changes one', async () => {
    const { api, page, click, type, submit, rows } = await open('c', 'policies');
    const [keep, mask] = rows('domain-policies');
    expect(keep).toContain('Keep contacts two years');
    expect(keep).toContain('governanceDomains.kind.retention');
    expect(mask).toContain('governanceDomains.notEnforced');
    await click('[data-open-policy="p-1"]');
    expect([...page.querySelectorAll('[data-line]')].map(one => one.getAttribute('data-line'))).toEqual(['retention', 'attribute_security']);
    await type('[data-policy-name-ar]', '');
    await click('[data-line="retention"] [data-line-out]');
    await submit('#policy-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/policies/p-1', {
      name_en: 'Keep contacts two years', name_ar: '', body_en: 'Delete them after that.', body_ar: '', enforcements: [{ kind: 'attribute_security', target_ref: 'contact.email' }], row_version: 5,
    });
  });

  it('drops the field when a line comes to hold for the whole record type', async () => {
    const { api, page, click, type, submit } = await open('c', 'policies');
    await click('[data-open-policy="p-1"]');
    expect(page.querySelectorAll('[data-line="retention"] xrm-field-picker')).toHaveLength(0);
    await type('[data-line="attribute_security"] select', 'residency');
    await submit('#policy-form');
    expect((api.patch.mock.calls[0][1] as { enforcements: unknown }).enforcements).toEqual([{ kind: 'retention', target_ref: 'contact' }, { kind: 'residency', target_ref: 'contact' }]);
  });

  it('keeps a policy that has exceptions, and says why', async () => {
    const { api, page, click } = await open('c', 'policies');
    api.delete.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'conflict', message: '…' }, null)));
    await click('[data-testid="policy-more-p-1"] button, button[data-testid="policy-more-p-1"]');
    await click('[data-delete-policy]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('governanceDomains.hasExceptions');
  });

  it('asks for an exception that holds through the chosen day, which somebody else decides', async () => {
    const { api, fixture, page, click, type, submit, rows, settle } = await open('c', 'policies');
    await click('[data-testid="policy-more-p-1"] button, button[data-testid="policy-more-p-1"]');
    await click('[data-exceptions]');
    expect(rows('exceptions')[0]).toContain('Old archive');
    expect(rows('exceptions')[0]).toContain('Approved');
    await click('[data-exception-ask]');
    fixture.debugElement.query(By.css('[data-testid="policy-exceptions"]')).query(By.directive(TypePickerComponent)).componentInstance.value.set('contact');
    await settle();
    await type('[data-exception-reason]', 'The archive moves next year');
    await type('[data-exception-until]', '2027-03-31');
    await submit('#exception-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/governance/policies/p-1/exceptions', {
      target_ref: 'contact', reason: 'The archive moves next year', expires_at: '2027-04-01T00:00:00.000Z',
    });
    expect(page.textContent).toContain('governanceDomains.exceptionSent');
  });

  it('offers no exception where nobody but the asker could decide', async () => {
    const { page, click } = await open('c', 'policies', { '/api/v1/admin/governance/domains': [{ ...CUSTOMERS, owners: ['u-9'], stewards: [] }] });
    await click('[data-testid="policy-more-p-1"] button, button[data-testid="policy-more-p-1"]');
    await click('[data-exceptions]');
    expect(page.querySelector<HTMLButtonElement>('[data-exception-ask]')!.disabled).toBe(true);
    expect(page.querySelector('[data-nobody-decides]')).not.toBeNull();
  });

  it('shows what is held for a legal matter and who asked for their data', async () => {
    const { rows } = await open('c', 'privacy');
    expect(rows('domain-holds')[0]).toContain('Case 7');
    expect(rows('domain-holds')[0]).toContain('governanceDomains.everyRecord');
    expect(rows('domain-holds')[0]).toContain('Active');
    expect(rows('domain-requests')[0]).toContain('sara@example.com');
    expect(rows('domain-requests')[0]).toContain('dataRequests.kind.erasure');
    expect(rows('domain-requests')[0]).toContain('Fulfilled');
  });

  it('deletes a domain, or says what still belongs to it', async () => {
    const { api, navigate, page, click } = await open('c');
    api.delete.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'conflict', message: '…' }, null)));
    await click('[data-testid="domain-more"] button, button[data-testid="domain-more"]');
    await click('[data-delete]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('governanceDomains.stillUsed Customers');
    await click('[data-testid="domain-more"] button, button[data-testid="domain-more"]');
    await click('[data-delete]');
    expect(api.delete).toHaveBeenLastCalledWith('/api/v1/admin/governance/domains/c');
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/governance-domains']);
  });
});
