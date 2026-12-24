import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { GapTopic } from '../services/knowledge.service';
import { GapQueueComponent } from './gap-queue.component';

const GAP: GapTopic = {
  id: 'g1', normalized_phrase: 'refund policy', first_seen_at: '2026-12-01T00:00:00Z', last_seen_at: '2026-12-20T00:00:00Z', hit_count: 14, status: 'open', addressed_page_ref: null, addressed_item_ref: null,
};

describe('knowledge gaps', () => {
  const setUp = (gaps: GapTopic[], refuse?: string) => adminPage('/api/v1/admin/knowledge/', { gaps: { items: gaps, total: gaps.length, page: 1, page_size: 50 } },
    { refuse, providers: [{ provide: EntityService, useValue: { list: () => of({ data: [] }) } }] });

  it('lists what nobody found an answer to, and leads to writing it', async () => {
    const { asked } = setUp([GAP]);
    const page = await openInTest(GapQueueComponent);
    expect(asked[0]).toEqual(['gaps', { page: '1', page_size: '50', status: 'open' }]);
    expect(page.rows('gaps')[0]).toContain('refund policy14');
    expect(page.find('[data-write="g1"]').getAttribute('href')).toBe('/xrm/entity/knowledge_data_item/form?title=refund%20policy');
  });

  // regression: a topic was once marked as answered without saying by what.
  it('asks which article answers it before anything is sent', async () => {
    const { sent } = setUp([GAP]);
    const page = await openInTest(GapQueueComponent);
    await page.press('[data-testid="gaps"] base-menu button');
    await page.press('[data-answered="g1"]');
    expect(sent).toEqual([]);
    expect(page.find<HTMLButtonElement>('button[form="gap-answer"]').disabled).toBe(true);
    const picker = page.part(RecordPickerComponent, '#gap-answer');
    expect(picker.only()).toEqual([{ field: 'lifecycle', op: 'eq', value: 'published' }]);
    picker.value.set('k7');
    await page.settle();
    await page.submit('#gap-answer');
    expect(sent).toEqual([['patch', 'gaps/g1', { status: 'addressed', addressed_item_ref: 'k7' }]]);
    expect(page.has('#gap-answer')).toBe(false);
    expect(page.text('[data-done]')).toBe('knowledgeGaps.said.addressed');
  });

  it('sets a topic aside, and opens it again', async () => {
    const { sent } = setUp([GAP, { ...GAP, id: 'g2', status: 'dismissed' }]);
    const page = await openInTest(GapQueueComponent, { state: 'all' });
    await page.press('[data-testid="gaps"] base-menu button');
    await page.press('[data-dismiss="g1"]');
    await page.press('[data-reopen="g2"]');
    expect(sent.map(([, , body]) => body)).toEqual([{ status: 'dismissed', addressed_item_ref: null }, { status: 'open', addressed_item_ref: null }]);
  });

  it('names the article or web page that answers a topic', async () => {
    const { asked } = setUp([{ ...GAP, status: 'addressed', addressed_item_ref: 'k7' }, { ...GAP, id: 'g2', status: 'addressed', addressed_page_ref: 'w1' }]);
    const page = await openInTest(GapQueueComponent, { state: 'addressed' });
    expect(asked[0][1]).toMatchObject({ status: 'addressed' });
    expect(page.rows('gaps')[0]).toContain('name of k7');
    expect([...page.page.querySelectorAll('[data-testid="gaps"] tbody a')].map(one => one.getAttribute('href'))).toEqual(['/xrm/entity/knowledge_data_item/form?id=k7', '/xrm/admin/content/pages/w1']);
    await page.press('[data-state="open"]');
    expect(page.navigate.mock.lastCall?.[1]?.queryParams).toEqual({ state: null });
  });

  it('is good news when it is empty', async () => {
    setUp([]);
    const page = await openInTest(GapQueueComponent);
    expect(page.text('base-message')).toContain('knowledgeGaps.none.open');
    expect(page.text('base-message')).toContain('knowledgeGaps.noneText');
  });
});
