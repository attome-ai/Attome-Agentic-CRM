import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import type { WorkItem } from './work-item';
import { WorkService } from './work.service';

const REQUEST: WorkItem = {
  provider: 'approvals', source_entity: 'approval_request', record_id: 'r1', title: 'Discount', state: 'pending', row_version: 4,
  actions: [{ key: 'approve', method: 'POST', route: '/api/v1/approvals/r1/decide' }, { key: 'reject', method: 'POST', route: '/api/v1/approvals/r1/decide' }],
};

describe('WorkService', () => {
  function setUp(fields: string[] = []) {
    const post = vi.fn((..._: unknown[]) => of({ results: [] }));
    const update = vi.fn((..._: unknown[]) => of({}));
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({ post }),
        { provide: EntityService, useValue: { update, getSchema: () => of({ fields: fields.map(name => ({ name })) }) } },
      ],
    });
    return { work: TestBed.inject(WorkService), post, update };
  }

  it('decides a request at the version it was listed at, with the reason', () => {
    const { work, post } = setUp();
    work.decide(REQUEST, 'reject', '  Too much ').subscribe();
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/r1/decide', { decision: 'reject', row_version: 4, comment: 'Too much' });
  });

  // negative: only a route of this server is called, and only one the item offers.
  it('refuses a decision the item does not offer', () => {
    const { work, post } = setUp();
    const refused = vi.fn();
    work.decide({ ...REQUEST, actions: [] }, 'approve').subscribe({ error: refused });
    work.decide({ ...REQUEST, actions: [{ key: 'approve', method: 'POST', route: 'https://elsewhere.example/' }] }, 'approve').subscribe({ error: refused });
    expect(refused).toHaveBeenCalledTimes(2);
    expect(post).not.toHaveBeenCalled();
  });

  it('decides many at once, each at its own version', () => {
    const { work, post } = setUp();
    work.decideMany([REQUEST, { ...REQUEST, record_id: 'r2', row_version: 1 }], 'approve').subscribe();
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/bulk-decide',
      { items: [{ id: 'r1', row_version: 4 }, { id: 'r2', row_version: 1 }], decision: 'approve' });
  });

  it('finishes an activity, with the CRM app\'s own mark where there is one', () => {
    const activity = { ...REQUEST, provider: 'activities', source_entity: 'activity' };
    const plain = setUp();
    plain.work.finish(activity).subscribe();
    expect(plain.update.mock.lastCall?.[2]).toEqual({ status: 'completed', completed_at: expect.any(String) });
    TestBed.resetTestingModule();
    const crm = setUp(['is_completed']);
    crm.work.finish(activity).subscribe();
    expect(crm.update).toHaveBeenCalledWith('activity', 'r1', expect.objectContaining({ is_completed: true }), 4);
  });
});
