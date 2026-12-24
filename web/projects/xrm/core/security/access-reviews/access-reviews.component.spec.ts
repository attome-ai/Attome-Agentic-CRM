import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { securityPage } from '../../../testing/security';
import { AccessReviewsComponent } from './access-reviews.component';
import { type AccessReviewItem, evidenceCsv } from './access-reviews.service';

const REVIEW = {
  id: 'c1', name: 'Sales, winter', scope: 'role', scope_role_id: 'r1', scope_team_id: null, scope_entity_id: null, due_date: '2027-01-08T00:00:00Z', status: 'active',
  item_count: 3, decided_count: 1, created_by: 'u-9', created_at: '2026-12-20T08:00:00Z',
};
const item = (id: string, over: object = {}): AccessReviewItem => ({
  id, subject_user_id: `s-${id}`, reviewer_user_id: null, grant_id: `g-${id}`, approval_request_id: `a-${id}`, decision: null, decision_reason: null, decided_by: null, decided_at: null, revoked_at: null, ...over,
} as unknown as AccessReviewItem);
const ITEMS = [item('i1', { reviewer_user_id: 'u-9' }), item('i2', { subject_user_id: 'u-9' }), item('i3', { decision: 'keep', decided_by: 'u-9', decided_at: '2026-12-21T08:00:00Z' })];
const ANSWERS = { 'access-reviews': [REVIEW], 'access-reviews/c1': REVIEW, 'access-reviews/c1/items': ITEMS };

afterEach(() => { vi.unstubAllGlobals(); });

describe('access reviews', () => {
  it('lists the reviews with what they go through and how far they are', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(AccessReviewsComponent);
    expect(page.rows('access-reviews')[0]).toContain('accessReviews.covers.role name of r1');
    expect(page.rows('access-reviews')[0]).toContain('accessReviews.progress 1 3');
  });

  it('starts one for a role, which holds through the chosen day', async () => {
    const { sent } = securityPage({ ...ANSWERS, 'post access-reviews': { ...REVIEW, id: 'c2' } });
    const page = await openInTest(AccessReviewsComponent);
    await page.press('[data-new]');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-name]', 'Sales, spring');
    page.part(RecordPickerComponent, 'xrm-new-review').value.set('r1');
    await page.type('[data-due]', '2027-03-31', 'change');
    await page.submit('#new-review');
    expect(sent).toEqual([['post', 'access-reviews', { name: 'Sales, spring', scope: 'role', due_date: '2027-04-01T00:00:00.000Z', scope_role_id: 'r1', scope_team_id: null, scope_entity: null }]]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'c2' } }));
  });

  it('keeps or takes away what somebody holds, never the reader’s own', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(AccessReviewsComponent, { id: 'c1' });
    expect(page.rows('review-items')).toHaveLength(3);
    expect(page.rows('review-items')[1]).toContain('accessReviews.own');
    expect(page.has('[data-keep="i2"]')).toBe(false);
    expect(page.has('[data-keep="i3"]')).toBe(false);
    await page.press('[data-keep="i1"]');
    await page.press('[data-take="i1"]');
    page.find<HTMLTextAreaElement>('[data-reason]').value = ' Moved on ';
    await page.submit('#take-away');
    expect(sent).toEqual([
      ['post', 'access-reviews/c1/items/i1/decide', { decision: 'keep', reason: null }],
      ['post', 'access-reviews/c1/items/i1/decide', { decision: 'revoke', reason: 'Moved on' }],
    ]);
  });

  it('shows only what the reader is to decide when they ask for it', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(AccessReviewsComponent, { id: 'c1' });
    await page.press('[data-mine]');
    expect(page.rows('review-items')).toHaveLength(1);
  });

  it('is saved as a file with names beside the ids', async () => {
    securityPage(ANSWERS);
    const saved: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => { saved.push(blob); return 'blob:x'; }, revokeObjectURL: () => undefined }));
    const page = await openInTest(AccessReviewsComponent, { id: 'c1' });
    await page.press('[data-evidence]');
    expect(saved).toHaveLength(1);
    const text = evidenceCsv(REVIEW as never, [item('i1', { reviewer_user_id: 'u2', decision: 'revoke', decision_reason: 'left, "for good"' })], id => `name of ${id}`);
    expect(text.split('\r\n')[1]).toContain('name of s-i1,s-i1,g-i1,name of u2,u2,revoke,"left, ""for good"""');
  });
});
