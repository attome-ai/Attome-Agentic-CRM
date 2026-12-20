import { TestBed } from '@angular/core/testing';
import { SdkService, LangService } from '@attome/base';
import { AdminService } from '@attome/xrm/core/admin/data';
import { of, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AiAgentCustomerAccessComponent, servesCustomers, type AccessPortal, type CustomerAccess } from './agent-customer-access.component';
import { sdkFromApi } from '../../testing/sdk-from-api';

const SETTING = '/api/v1/admin/ai/agents/a1/customer-access';
const UNSET: CustomerAccess = {
  webportal_id: null, visitor_level: 'knowledge', signed_in_level: 'knowledge',
  blocked_entities: [], blocked_actions: [], channel_sign_in: false, trial_with_customers: false, signed_in_idle_minutes: 30,
  row_version: 0,
};
const PORTALS: AccessPortal[] = [
  { id: 'p1', name: 'Customers', keyword: 'customers', portal_type: 'authenticated', is_enabled: true },
  { id: 'p2', name: 'Old', keyword: 'old', portal_type: 'mixed', is_enabled: false },
  { id: 'p3', name: 'Site', keyword: 'site', portal_type: 'anonymous', is_enabled: true },
];
const page = <T>(items: T[]) => ({ items, total: items.length, page: 1, page_size: 200 });

function setup(stored: CustomerAccess = UNSET, visitorRole = false) {
  const api = {
    get: vi.fn((url: string): Observable<unknown> => {
      if (url === SETTING) return of(stored);
      if (url.endsWith('/roles')) return of(page([{ id: 'r1', name: 'mine', is_visitor: visitorRole }]));
      return of(page(PORTALS));
    }),
    put: vi.fn((_url: string, body: object): Observable<unknown> =>
      of({ ...stored, ...body, row_version: stored.row_version + 1 })),
  };
  TestBed.configureTestingModule({
    imports: [AiAgentCustomerAccessComponent],
    providers: [
      { provide: SdkService, useValue: sdkFromApi(api) },
      { provide: AdminService, useValue: {
        listEntities: () => of([{ id: 'e1', logicalname: 'sales_order', name: 'Order', is_active: true }]),
      } },
      { provide: LangService, useValue: {
        translate: (key: string) => key, intlLocale: () => 'en-US', errorText: () => 'error',
      } },
    ],
  });
  const fixture = TestBed.createComponent(AiAgentCustomerAccessComponent);
  fixture.componentRef.setInput('agentId', 'a1');
  fixture.detectChanges();
  const el: HTMLElement = fixture.nativeElement;
  const choose = (id: string, value: string) => {
    const select = el.querySelector<HTMLSelectElement>(`#${id}`)!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  const click = (selector: string) => {
    el.querySelector<HTMLElement>(selector)!.click();
    fixture.detectChanges();
  };
  const block = (text: string) => {
    el.querySelector<HTMLInputElement>('#ca-entity')!.value = text;
    click('[data-block-entity]');
  };
  return { api, fixture, el, choose, click, block };
}

describe('AiAgentCustomerAccessComponent (N18)', () => {
  it('offers only a portal a bot can serve, and saves nothing until one is chosen', () => {
    const { api, el, click } = setup();
    const offered = Array.from(el.querySelectorAll<HTMLOptionElement>('#ca-portal option')).map(o => o.value);
    expect(offered).toEqual(['', 'p1']);
    expect(el.querySelector<HTMLButtonElement>('[data-save]')!.disabled).toBe(true);
    click('[data-save]');
    expect(api.put).not.toHaveBeenCalled();
  });

  it('saves the whole setting with the version it read', () => {
    const { api, el, choose, click, block } = setup();
    choose('ca-portal', 'p1');
    choose('ca-signed-in', 'full');
    choose('ca-visitor', 'read');
    click('[data-action="customer.record.delete"]');
    block('order'); // by its display name
    click('[data-save]');
    expect(api.put).toHaveBeenCalledWith(SETTING, {
      webportal_id: 'p1', visitor_level: 'read', signed_in_level: 'full',
      blocked_entities: ['sales_order'], blocked_actions: ['customer.record.delete'],
      channel_sign_in: false, trial_with_customers: false, signed_in_idle_minutes: 30, row_version: 0,
    });
    expect(el.querySelector('[role="status"]')?.textContent).toContain('aiCustomerAccess.saved');
    // The next save carries the version the first one returned.
    choose('ca-visitor', 'knowledge');
    click('[data-save]');
    expect(api.put).toHaveBeenLastCalledWith(SETTING, expect.objectContaining({ row_version: 1 }));
  });

  it('refuses to block a name that is no entity, and unblocks one', () => {
    const { fixture, el, click, block } = setup({ ...UNSET, webportal_id: 'p1', blocked_entities: ['sales_order'], row_version: 2 });
    block('ordr');
    expect(el.textContent).toContain('aiCustomerAccess.unknownEntity');
    expect(fixture.componentInstance.draft()?.blocked_entities).toEqual(['sales_order']);
    click('[data-blocked-entities] button');
    expect(fixture.componentInstance.draft()?.blocked_entities).toEqual([]);
  });

  it('warns when visitors are given a level but the portal has no visitor role', () => {
    const { el, choose } = setup({ ...UNSET, webportal_id: 'p1', row_version: 1 });
    expect(el.querySelector('[data-no-visitor-role]')).toBeNull();
    choose('ca-visitor', 'read');
    expect(el.querySelector('[data-no-visitor-role]')).not.toBeNull();
  });

  it('does not warn when the portal has one', () => {
    const { el } = setup({ ...UNSET, webportal_id: 'p1', visitor_level: 'full', row_version: 1 }, true);
    expect(el.querySelector('[data-no-visitor-role]')).toBeNull();
  });

  it('still shows a stored portal that was turned off, and says so', () => {
    const { el } = setup({ ...UNSET, webportal_id: 'p2', row_version: 1 });
    expect(el.querySelector<HTMLSelectElement>('#ca-portal')!.value).toBe('p2');
    expect(el.querySelector('[data-portal-unusable]')).not.toBeNull();
  });

  it('on a conflict keeps the edits and offers to read the setting again', () => {
    const { api, fixture, el, choose, click } = setup({ ...UNSET, webportal_id: 'p1', row_version: 1 });
    api.put.mockReturnValueOnce(throwError(() => ({ kind: 'conflict', message: 'changed' })));
    choose('ca-signed-in', 'full');
    click('[data-save]');
    expect(fixture.componentInstance.draft()?.signed_in_level).toBe('full');
    click('[data-reload]');
    expect(fixture.componentInstance.draft()?.signed_in_level).toBe('knowledge');
    expect(el.querySelector('[data-reload]')).toBeNull();
  });

  it('a portal serves customers only when it is enabled and has accounts', () => {
    expect(PORTALS.map(servesCustomers)).toEqual([true, false, false]);
  });

  it('saves the idle minutes only within their range', () => {
    const { api, el, fixture, click } = setup({ ...UNSET, webportal_id: 'p1', row_version: 1 });
    const minutes = (value: string) => {
      const input = el.querySelector<HTMLInputElement>('#ca-idle')!;
      input.value = value;
      input.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    minutes('2');
    expect(fixture.componentInstance.draft()?.signed_in_idle_minutes).toBe(30);
    minutes('90');
    click('[data-save]');
    expect(api.put).toHaveBeenLastCalledWith(SETTING, expect.objectContaining({ signed_in_idle_minutes: 90 }));
  });

  it('lets customers sign in on WhatsApp and SMS only when ticked', () => {
    const { api, el, click } = setup({ ...UNSET, webportal_id: 'p1', row_version: 1 });
    const box = el.querySelector<HTMLInputElement>('[data-channel-sign-in]')!;
    expect(box.checked).toBe(false);
    click('[data-channel-sign-in]');
    click('[data-save]');
    expect(api.put).toHaveBeenLastCalledWith(SETTING, expect.objectContaining({ channel_sign_in: true }));
  });
});
