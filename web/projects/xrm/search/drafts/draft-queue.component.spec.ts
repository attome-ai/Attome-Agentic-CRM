import { apiErrorOf } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { DraftQueueComponent } from './draft-queue.component';

const DRAFT = { id: 'k1', data: { title: 'Refund policy' }, lookups: { data_source_ref: { name: 'Policies' } }, updated_at: '2026-12-21T00:00:00Z', row_version: 0 };

describe('knowledge drafts', () => {
  function setUp() {
    const entities = {
      list: vi.fn((_entity: string, _query: unknown) => of({ data: [DRAFT] })), get: vi.fn(() => of({ ...DRAFT, row_version: 7 })),
      update: vi.fn((..._sent: unknown[]) => of({})), delete: vi.fn((..._sent: unknown[]) => of(undefined)),
    };
    return { entities, ...adminPage('/api/v1/', {}, { providers: [{ provide: EntityService, useValue: entities }] }) };
  }

  it('lists the articles that wait, with their source', async () => {
    const { entities } = setUp();
    const page = await openInTest(DraftQueueComponent);
    expect(entities.list.mock.lastCall?.[1]).toMatchObject({ filters: [{ field: 'lifecycle', op: 'eq', value: 'draft' }] });
    expect(page.rows('drafts')[0]).toContain('Refund policyPolicies');
    expect(page.find('[data-testid="drafts"] tbody a').getAttribute('href')).toBe('/xrm/entity/knowledge_data_item/form?id=k1');
  });

  it('publishes the newest version', async () => {
    const { entities } = setUp();
    const page = await openInTest(DraftQueueComponent);
    await page.press('[data-publish="k1"]');
    expect(entities.update).toHaveBeenCalledWith('knowledge_data_item', 'k1', { lifecycle: 'published' }, 7);
    expect(page.text('[data-done]')).toBe('knowledgeDrafts.published Refund policy');
  });

  it('deletes only after a question', async () => {
    const { entities, confirm } = setUp();
    confirm.mockResolvedValueOnce(false);
    const page = await openInTest(DraftQueueComponent);
    const remove = async () => { await page.press('[data-testid="drafts"] base-menu button'); await page.press('[data-delete="k1"]'); };
    await remove();
    expect(entities.delete).not.toHaveBeenCalled();
    await remove();
    expect(entities.delete).toHaveBeenCalledWith('knowledge_data_item', 'k1');
  });

  // negative: whoever may not change the article is told so.
  it('says why when it may not be published', async () => {
    const { entities } = setUp();
    entities.update.mockReturnValue(throwError(() => apiErrorOf(403, { error: 'forbidden', message: 'x' }, null)));
    const page = await openInTest(DraftQueueComponent);
    await page.press('[data-publish="k1"]');
    expect(page.text('[data-failed]')).toBe('words for the error');
  });
});
