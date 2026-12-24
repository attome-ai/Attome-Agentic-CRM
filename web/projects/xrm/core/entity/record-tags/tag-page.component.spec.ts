import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { MenuService } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { TagPageComponent, type TaggedRecord } from './tag-page.component';

describe('TagPageComponent (B4-T4)', () => {
  const open = (get: ReturnType<typeof vi.fn>, inputs: Record<string, unknown> = {}) => {
    TestBed.configureTestingModule({
      providers: [...pageProviders({ get }), { provide: MenuService, useValue: { listName: (entity: string) => (entity === 'account' ? 'Accounts' : null) } }],
    });
    return openInTest(TagPageComponent, { tagId: 'tag-1', ...inputs });
  };
  const tagged = (...items: TaggedRecord[]) => vi.fn(() => of({ items }));

  it('is named after the tag, with a card for each type and its records by name', async () => {
    const get = tagged({ entity: 'contact', record_id: 'r2', label: null }, { entity: 'account', record_id: 'r1', label: 'Acme' }, { entity: 'account', record_id: 'r3', label: 'Beta' });
    const page = await open(get, { name: 'VIP' });
    expect(get).toHaveBeenCalledWith('/api/v1/tags/tag-1/records');
    expect(page.text('h1')).toBe('recordTags.pageNamed VIP');
    expect([...page.page.querySelectorAll('[data-type]')].map(card => card.getAttribute('data-type'))).toEqual(['account', 'contact']);
    expect(page.text('[data-type="account"] h2')).toBe('Accounts 2');
    expect(page.find('[data-type="account"] .cell-link').getAttribute('href')).toBe('/xrm/entity/account/form?id=r1');
    expect(page.find('[data-type="account"] [data-list]').getAttribute('href')).toBe('/xrm/entity/account/list?tag=tag-1');
    // regression: a record without a name was shown as its id.
    expect(page.text('[data-type="contact"]')).toContain('names.unnamed');
    expect(page.page.textContent).not.toContain('r2');
  });

  it('shows the first few of many, and leads to all of them', async () => {
    const page = await open(tagged(...Array.from({ length: 200 }, (_, at) => ({ entity: 'account', record_id: `r${at}`, label: `Account ${at}` }))));
    expect(page.page.querySelectorAll('[data-type="account"] .cell-link').length).toBe(8);
    expect(page.text('[data-list]')).toBe('recordTags.allInList');
    expect(page.text('.page-lead')).toBe('recordTags.pageLeadMost');
  });

  it('tells a tag nobody uses from one that is gone', async () => {
    const page = await open(tagged());
    expect(page.text('base-message')).toContain('recordTags.pageEmpty');
    TestBed.resetTestingModule();
    const gone = await open(vi.fn(() => throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null))));
    expect(gone.has('[data-gone]')).toBe(true);
  });
});
