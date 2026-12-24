import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { UNSUBSCRIBE } from './email-design';
import { EmailDesignListComponent } from './email-design-list.component';

const STOP_ONLY = JSON.stringify({ blocks: [{ type: 'button', label: 'Stop', href: UNSUBSCRIBE, plain: true }] });
const design = (id: string, more: Record<string, unknown> = {}) => ({
  id, row_version: 1, created_at: '2026-12-01T08:00:00Z', updated_at: '2026-12-20T08:00:00Z', data: { name: `Email ${id}`, subject: 'Hello', locale: 'en', design: STOP_ONLY, ...more },
});

describe('EmailDesignListComponent (E2-T1)', () => {
  let records: Record<'list' | 'getSchema' | 'delete', ReturnType<typeof vi.fn>>;
  let allowed: string[];
  let sure: boolean;

  beforeEach(() => {
    allowed = ['read', 'create', 'update', 'delete'];
    sure = true;
    records = {
      list: vi.fn(() => of({ data: [design('a'), design('b', { locale: 'ar', subject: null })], meta: { total: 2 } })),
      getSchema: vi.fn(() => of({ id: 't', name: 'Email design', fields: [], relationships: [], allowed_actions: allowed })),
      delete: vi.fn(() => of(undefined)),
    };
    TestBed.configureTestingModule({
      imports: [EmailDesignListComponent],
      providers: [...pageProviders({}), { provide: EntityService, useValue: records }, { provide: DialogService, useValue: { confirm: vi.fn(async () => sure) } }],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(EmailDesignListComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    return { root, settle, links: (selector: string) => [...root.querySelectorAll(selector)].map(link => link.getAttribute('href')) };
  }

  it('lists the emails that changed last, and which of them could be sent', async () => {
    const { root, links } = await render();
    expect(records.list).toHaveBeenCalledWith('marketing_email_design', { limit: 200, sorts: [{ field: 'modified_at', dir: 'desc' }] });
    expect(links('tbody a[href]:not([role])')).toEqual(['/xrm/marketing/email-designer/a', '/xrm/marketing/email-designer/b']);
    // The second one has no subject yet.
    expect([...root.querySelectorAll('tbody base-status')].map(state => state.textContent?.trim())).toEqual(['Ready', 'Draft']);
    expect(root.querySelector('[data-testid="email-starters"]')).toBeNull();
  });

  it('starts a new one empty or with a ready design', async () => {
    const { links } = await render();
    expect(links('[data-from]')).toEqual(['', '?from=announcement', '?from=newsletter', '?from=invitation', '?from=offer', '?from=comeback'].map(more => `/xrm/marketing/email-designer/new${more}`));
  });

  it('shows the ready designs while there are no emails', async () => {
    records.list.mockReturnValue(of({ data: [], meta: { total: 0 } }));
    const { root, links } = await render();
    expect(links('[data-start]')).toHaveLength(6);
    expect(root.querySelectorAll('[data-testid="email-starters"] svg')).toHaveLength(6);
    expect(root.querySelector('table')).toBeNull();
  });

  it('deletes one after asking, and offers nothing that is not allowed', async () => {
    const { root, settle } = await render();
    root.querySelector<HTMLElement>('[data-testid="delete-email"]')!.click();
    await settle();
    expect(records.delete).toHaveBeenCalledWith('marketing_email_design', 'a');
    expect(root.querySelectorAll('tbody tr')).toHaveLength(1);

    allowed = ['read'];
    const { root: other } = await render();
    expect(other.querySelector('[data-testid="new-email"]')).toBeNull();
    expect(other.querySelector('[data-testid="delete-email"]')).toBeNull();
  });

  it('keeps one nobody confirmed, and says so when deleting fails', async () => {
    sure = false;
    const { root, settle } = await render();
    root.querySelector<HTMLElement>('[data-testid="delete-email"]')!.click();
    await settle();
    expect(records.delete).not.toHaveBeenCalled();
    sure = true;
    records.delete.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    root.querySelector<HTMLElement>('[data-testid="delete-email"]')!.click();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    expect(root.querySelectorAll('tbody tr')).toHaveLength(2);
  });

  it('says so when marketing is not installed here', async () => {
    records.list.mockReturnValue(throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null)));
    const { root } = await render();
    expect(root.querySelector('xrm-app-missing')).not.toBeNull();
    expect(root.querySelector('[data-testid="new-email"]')).toBeNull();
  });
});
