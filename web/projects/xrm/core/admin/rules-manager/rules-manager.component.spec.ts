import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminService, BusinessRule, BusinessRulesService, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { pageProviders } from '../../../testing/page-providers';
import { RulesManagerComponent, effectCounts } from './rules-manager.component';

function rule(over: Partial<BusinessRule>): BusinessRule {
  return {
    id: 'r1', entity_logicalname: 'deal', name: 'n', kind: 'business', display_name: null, description: null, applies_to: 'all', roles: [], condition: { all: [] }, policies: [],
    target_field: null, expression: null, message: null, severity: 'error', is_active: true, display_order: 0, version: 0, row_version: 1, owner_layer: 'project',
    disabled_reason: null, applies_to_nobody: false, load_error: null, warnings: [], ...over,
  };
}

describe('effectCounts', () => {
  it('counts what a rule does, each kind once', () => {
    expect(effectCounts(rule({
      policies: [{ type: 'error', message: 'm' }, { type: 'hidden', field: 'a' }, { type: 'hidden', field: 'b' }, { type: 'add_tag', value: 'vip' }],
    }))).toEqual([{ type: 'hidden', count: 2 }, { type: 'error', count: 1 }, { type: 'add_tag', count: 1 }]);
  });
});

describe('RulesManagerComponent', () => {
  const service = { list: vi.fn(), get: vi.fn(), staffRoles: vi.fn(), portalRoles: () => of([]) };

  beforeEach(() => {
    service.list.mockReset().mockReturnValue(of([
      rule({
        id: 'r1', name: 'closed_lock', display_name: 'Closed deals stay closed', applies_to: 'roles', roles: [
          { id: 'x', name: 'Sales', portal_role: false, portal: null, live: true }, { id: 'y', name: 'Guest', portal_role: true, portal: 'Shop', live: true },
        ], policies: [{ type: 'disabled', field: 'amount' }],
      }),
      rule({ id: 'r2', name: 'route', display_name: 'Send to the queue', entity_logicalname: 'service_ticket', kind: 'routing', disabled_reason: 'field_deleted:region' }),
    ]));
    service.staffRoles.mockReset().mockReturnValue(of([]));
    service.get.mockReset().mockImplementation((id: string) => of(rule({ id, display_name: 'Closed deals stay closed' })));
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({ get: () => of({ items: [], total: 0 }), post: () => of({}) }),
        provideRouter([{ path: 'xrm/admin/rules', component: RulesManagerComponent }], withComponentInputBinding()),
        { provide: BusinessRulesService, useValue: service },
        { provide: AdminService, useValue: { listEntities: () => of([]), getEntity: () => of({ attributes: [] }) } },
        { provide: ChangesetContextService, useValue: { editingLayer: signal<string | null>(null) } },
      ],
    });
  });

  async function open(address = '/xrm/admin/rules') {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(address, RulesManagerComponent);
    harness.detectChanges();
    return { harness, el: harness.routeNativeElement as HTMLElement };
  }

  it('lists the rules with whom they are for, what they do and how they stand', async () => {
    const { el } = await open();
    const rows = [...el.querySelectorAll('tbody tr')].map(row => row.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Closed deals stay closed');
    expect(rows[0]).toContain('Sales');
    expect(rows[0]).toContain('Shop: Guest');
    expect(rows[0]).toContain('BusinessRules.says.disabled');
    expect(rows[1]).toContain('businessRules.kinds.routing');
    expect(el.querySelector('tbody a')?.getAttribute('href')).toBe('/xrm/admin/rules?id=r1');
  });

  it('says that the roles are missing when they could not be read, and reads them again', async () => {
    service.staffRoles.mockReturnValueOnce(throwError(() => ({ kind: 'internal' })));
    const { harness, el } = await open('/xrm/admin/rules?id=new');
    const missing = () => el.querySelector('[data-testid="parts-failed"]');
    expect(missing()?.getAttribute('role')).toBe('alert');
    missing()!.querySelector('button')!.click();
    harness.detectChanges();
    expect(missing()).toBeNull();
    expect(service.staffRoles).toHaveBeenCalledTimes(2);
  });

  it('opens the rule its address names', async () => {
    const { el } = await open('/xrm/admin/rules?id=r1');
    expect(service.get).toHaveBeenCalledWith('r1');
    expect(el.querySelector('xrm-business-rule-editor h1')?.textContent).toContain('Closed deals stay closed');
  });

  it('begins a new rule without asking for one', async () => {
    const { el } = await open('/xrm/admin/rules?id=new');
    expect(service.get).not.toHaveBeenCalled();
    expect(el.querySelector('xrm-business-rule-editor h1')?.textContent).toContain('businessRules.rule.new');
  });

  it('follows the address to another rule', async () => {
    const { harness, el } = await open('/xrm/admin/rules?id=r1');
    await harness.navigateByUrl('/xrm/admin/rules?id=r2');
    harness.detectChanges();
    expect(service.get).toHaveBeenLastCalledWith('r2');
    await harness.navigateByUrl('/xrm/admin/rules');
    harness.detectChanges();
    expect(el.querySelector('xrm-business-rule-editor')).toBeNull();
  });

  it('says when a rule cannot be read', async () => {
    service.get.mockReturnValue(throwError(() => ({ kind: 'not_found' })));
    const { el } = await open('/xrm/admin/rules?id=gone');
    expect(el.textContent).toContain('words for the error');
  });
});
