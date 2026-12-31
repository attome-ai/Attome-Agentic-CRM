import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { StepUpService } from '@attome/base/step-up';
import { type Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { AccessRequestsComponent } from './access-requests.component';

const REQUESTS = '/api/v1/catalog/access-requests';
const request = (more: object = {}) => ({
  id: 'r-1', asset_id: 'a-3', requester_id: 'u-1', reason: 'Payroll in January', status: 'pending', decided_by: null, decided_at: null, approval_request_id: null, created_at: '2026-12-22T09:00:00Z', can_grant: true,
  asset: { id: 'a-3', kind: 'attribute', ref: 'employee.salary', parent_ref: 'employee', name_en: 'Salary', name_ar: null }, ...more,
});
const ROLES = [{ id: 'role-1', name: 'Payroll', description: 'Reads salaries.', privileges: 7 }, { id: 'role-2', name: 'Head of HR', description: null, privileges: 86 }];

describe('AccessRequestsComponent (L4-T3)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open({ items = [request()] as object[], roles = ROLES as object[] } = {}) {
    const api = {
      get: vi.fn((path: string, _query?: unknown) => of(path === REQUESTS ? { items, total: items.length, page: 1, page_size: 50 } : { items: roles, total: roles.length, page: 1, page_size: 200 })),
      post: vi.fn((..._: unknown[]): unknown => of(request({ status: 'granted' }))),
    };
    const confirm = vi.fn(async () => true);
    const run = vi.fn((_operation: string, ask: () => Observable<unknown>) => ask());
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }, { provide: StepUpService, useValue: { run } }] });
    const fixture = TestBed.createComponent(AccessRequestsComponent);
    const answered = vi.fn();
    fixture.componentInstance.answered.subscribe(answered);
    const root: HTMLElement = fixture.nativeElement;
    document.body.append(root);
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 3; turn++) { await fixture.whenStable(); fixture.detectChanges(); } };
    await settle();
    const text = (selector: string) => (root.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const click = async (selector: string): Promise<void> => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const submit = async (): Promise<void> => { root.querySelector('#give-access')!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    return { api, confirm, run, answered, root, text, click, submit, settle };
  }

  it('says who asks for what, and why', async () => {
    const { api, root, text } = await open();
    expect(api.get).toHaveBeenCalledWith(REQUESTS, { status: 'pending', page: 1, page_size: 50 });
    const row = text('[data-testid="access-requests"] tbody tr');
    for (const part of ['name of u-1', 'Salary', 'employee', 'Payroll in January', '22 Dec 2026']) expect(row).toContain(part);
    expect(root.querySelector('[data-testid="access-requests"] tbody a')?.getAttribute('href')).toBe('/xrm/admin/data/catalog?id=a-3');
  });

  it('gives access with a chosen role until a day, after the person confirms who they are', async () => {
    const { api, run, answered, root, text, click, submit } = await open();
    await click('[data-give="r-1"]');
    expect(api.get).toHaveBeenLastCalledWith(`${REQUESTS}/r-1/roles`);
    expect(text('[data-role="role-1"]')).toContain('Reads salaries.');
    expect(text('[data-role="role-1"]')).toContain('dataCatalog.rights 7 7');
    // Nothing is chosen for them: a role gives more than this one thing.
    expect(root.querySelector<HTMLButtonElement>('[data-give-now]')!.disabled).toBe(true);
    await click('[data-role="role-1"] input');
    const until = root.querySelector<HTMLInputElement>('[data-until]')!;
    until.value = '2027-01-31';
    until.dispatchEvent(new Event('change'));
    await submit();
    expect(run).toHaveBeenCalledExactlyOnceWith('role_change', expect.any(Function));
    // Through the last day of January.
    expect(api.post).toHaveBeenCalledExactlyOnceWith(`${REQUESTS}/r-1/decide`, { grant: true, role_id: 'role-1', valid_until: '2027-02-01T00:00:00.000Z' });
    expect(text('[role="status"]')).toContain('dataCatalog.given name of u-1');
    expect(answered).toHaveBeenCalledOnce();
  });

  it('says that a second administrator has to agree', async () => {
    const { api, text, click, submit } = await open();
    api.post.mockReturnValueOnce(of(request({ status: 'granted', approval_request_id: 'p-1' })));
    await click('[data-give="r-1"]');
    await click('[data-role="role-2"] input');
    await submit();
    expect(api.post).toHaveBeenCalledWith(`${REQUESTS}/r-1/decide`, { grant: true, role_id: 'role-2', valid_until: null });
    expect(text('[role="status"]')).toContain('dataCatalog.givenLater');
  });

  it('explains when no role fits, and when somebody else was faster', async () => {
    const none = await open({ roles: [] });
    await none.click('[data-give="r-1"]');
    expect(none.text('[data-testid="give-access"]')).toContain('dataCatalog.noRole');
    TestBed.resetTestingModule();
    const { api, text, click, submit } = await open();
    api.post.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    await click('[data-give="r-1"]');
    await click('[data-role="role-1"] input');
    await submit();
    expect(text('#give-access [role="alert"]')).toContain('dataCatalog.answeredAlready');
  });

  // regression: a data owner could give themselves a role by answering their own request.
  it('leaves one\'s own request to somebody else, and lets them take it back', async () => {
    const { api, root, text, click } = await open({ items: [request({ can_grant: false })] });
    expect(root.querySelector('[data-give]')).toBeNull();
    expect(text('[data-own]')).toBe('dataCatalog.yourOwn');
    await click('[data-refuse="r-1"]');
    expect(api.post).toHaveBeenCalledExactlyOnceWith(`${REQUESTS}/r-1/decide`, { grant: false });
  });

  it('declines after a question', async () => {
    const { api, confirm, text, click } = await open();
    confirm.mockResolvedValueOnce(false);
    await click('[data-refuse="r-1"]');
    expect(api.post).not.toHaveBeenCalled();
    await click('[data-refuse="r-1"]');
    expect(api.post).toHaveBeenCalledExactlyOnceWith(`${REQUESTS}/r-1/decide`, { grant: false });
    expect(text('[role="status"]')).toContain('dataCatalog.refused name of u-1');
  });

  it('shows the answers of the earlier ones', async () => {
    const items = [request({ status: 'granted', decided_by: 'u-2', approval_request_id: 'p-1' }), request({ id: 'r-2', status: 'refused', decided_by: 'u-2' })];
    const { api, root, click } = await open({ items });
    await click('[data-waiting="false"]');
    expect(api.get).toHaveBeenLastCalledWith(REQUESTS, { status: null, page: 1, page_size: 50 });
    const rows = [...root.querySelectorAll('[data-testid="access-requests"] tbody tr')].map(row => row.textContent);
    expect(rows[0]).toContain('dataCatalog.status.approving');
    expect(rows[1]).toContain('dataCatalog.status.refused');
    expect(rows[1]).toContain('name of u-2');
    expect(root.querySelector('[data-give], [data-refuse]')).toBeNull();
  });
});
