import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { type AiFollowupItem, AiFollowupsComponent } from './ai-followups.component';

const ITEMS: AiFollowupItem[] = [
  { id: 'f1', entity: 'opportunity', record_id: 'o1', reason: 'stalled_deal', status: 'open', created_at: '2026-12-14T08:00:00Z', row_version: 4 },
  { id: 'f2', entity: 'task', record_id: 't1', reason: 'overdue_task', status: 'reminded', created_at: '2026-12-16T08:00:00Z', row_version: 2 },
];

async function open(items = ITEMS) {
  const stub = adminPage('/api/v1/ai/', { 'follow-ups': items });
  return { ...stub, ...await openInTest(AiFollowupsComponent) };
}

describe('Follow-ups', () => {
  it('names the records that went quiet and links to them', async () => {
    const page = await open();
    expect(page.rows('follow-ups')).toHaveLength(2);
    expect(page.rows('follow-ups')[0]).toContain('name of o1');
    expect(page.rows('follow-ups')[0]).toContain('aiFollowups.reason.stalled_deal');
    expect(page.find('[data-testid="follow-ups"] tbody a').getAttribute('href')).toBe('/xrm/entity/opportunity/form?id=o1');
  });

  it('drops one in the version the reader saw', async () => {
    const page = await open();
    await page.press('[data-dismiss]');
    expect(page.sent).toEqual([['post', 'follow-ups/f1/dismiss', {}, { ifMatch: 4 }]]);
    expect(page.text('[data-done]')).toContain('aiFollowups.dismissed');
  });

  it('says that there is nothing', async () => {
    expect((await open([])).text('base-data-table')).toContain('aiFollowups.none');
  });
});
