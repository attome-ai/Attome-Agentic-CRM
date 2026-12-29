import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { GoldenRecordPanelComponent } from './golden-record-panel.component';

const field = (name: string, display_name: string) => ({ id: name, entity_id: 'e', name, display_name, field_type: 'text', options: null, is_required: false });
const from = (attribute: string, more: Record<string, unknown> = {}) => ({
  attribute, rule: 'source_system_rank', chosen_at: '2026-10-20T09:00:00Z', pinned: false, contribution_id: 'c-1', source_system: 'erp', external_id: 'E-1', received_at: '2026-10-20T08:00:00Z', ...more,
});

async function open(more: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    '/api/v1/schema/account': { name: 'Account', plural_name: 'Accounts', fields: [field('name', 'Name'), field('name_ar', 'Arabic name'), field('phone', 'Phone'), field('notes', 'Notes')], relationships: [] },
    '/api/v1/account/a-1': { data: { name: 'Acme Trading', name_ar: 'أكمي للتجارة', phone: '+966 11 000 0001', notes: 'not from elsewhere' } },
    '/api/v1/master/account/a-1/provenance': { items: [from('name'), from('name_ar', { source_system: 'crm', external_id: 'C-9', rule: 'most_recent' }), from('phone', { pinned: true, source_system: null, external_id: null, received_at: null })] },
    '/api/v1/master/account/a-1/xref': { items: [
      { contribution_id: 'c-1', source_system: 'erp', external_id: 'E-1', status: 'attached', received_at: '2026-10-20T08:00:00Z' },
      { contribution_id: 'c-2', source_system: 'crm', external_id: 'C-9', status: 'held', received_at: '2026-10-21T08:00:00Z' },
    ] },
    '/api/v1/master/entities': { items: [{ entity: 'account', source_systems: ['crm', 'erp'], may_act: true }] },
    ...more,
  };
  const api = {
    get: vi.fn((path: string) => of(answers[path] ?? { items: [] })), getAllPages: vi.fn(() => of([])),
    post: vi.fn((_path: string, _body?: unknown) => of<unknown>(null)), delete: vi.fn((_path: string) => of<unknown>(null)),
  };
  const confirm = vi.fn(async (_question: { message: string }) => true);
  TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
  const fixture = TestBed.createComponent(GoldenRecordPanelComponent);
  fixture.componentRef.setInput('entityName', 'account');
  fixture.componentRef.setInput('recordId', 'a-1');
  const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
  await settle();
  const page = fixture.nativeElement as HTMLElement;
  const rows = (table: string) => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
  const click = async (selector: string) => { page.querySelector<HTMLButtonElement>(selector)!.click(); await settle(); };
  return { api, confirm, page, rows, click, settle };
}

describe('GoldenRecordPanelComponent (L1-T9)', () => {
  it('shows every value that was chosen, in the order of the form, with where it came from and why', async () => {
    const { rows } = await open();
    const [name, arabic, phone, ...none] = rows('golden-values');
    expect(none).toEqual([]);
    expect(name).toContain('NameAcme Trading');
    expect(name).toContain('erpE-1');
    expect(name).toContain('masterData.rule.source_system_rank');
    expect(arabic).toContain('أكمي للتجارة');
    expect(arabic).toContain('masterData.rule.most_recent');
    expect(phone).toContain('masterData.byPerson');
    expect(phone).toContain('masterData.rule.pinned');
  });

  it('pins a value, and lets go of a pinned one', async () => {
    const { api, page, click } = await open();
    await click('[data-pin="name"]');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/master/account/a-1/pins', { attribute: 'name' });
    expect(page.querySelector('[role="status"]')?.textContent).toContain('masterData.pinned Name');
    await click('[data-pin="phone"]');
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/api/v1/master/account/a-1/pins/phone');
    expect(api.get.mock.calls.filter(([path]) => path.endsWith('/provenance'))).toHaveLength(3);
  });

  it('says so when a value cannot be pinned', async () => {
    const { api, page, click } = await open();
    api.post.mockReturnValueOnce(throwError(() => ({ status: 409, kind: 'conflict' })));
    await click('[data-pin="name"]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });

  it('offers nothing to somebody who only may read', async () => {
    const { page, rows } = await open({ '/api/v1/master/entities': { items: [{ entity: 'account', source_systems: [], may_act: false }] } });
    expect(rows('golden-values')).toHaveLength(3);
    expect(page.querySelectorAll('[data-pin], [data-leave-out]')).toHaveLength(0);
  });

  it('leaves out what one system sent, after asking', async () => {
    const { api, confirm, page, rows, click, settle } = await open();
    expect(rows('system-versions')[1]).toContain('masterData.status.held');
    expect(page.querySelectorAll('[data-leave-out]')).toHaveLength(1);
    await click('[data-leave-out]');
    await settle();
    expect(confirm.mock.calls[0][0].message).toBe('masterData.leaveOutText erp');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/master/account/contributions/c-1/detach', {});
    expect(page.textContent).toContain('masterData.leftOut erp');
  });
});
