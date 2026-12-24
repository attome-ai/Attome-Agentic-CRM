import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalRequestItem } from '../../../services/approvals-admin.service';
import { pageProviders } from '../../../../../testing/page-providers';
import { ApprovalQueueListComponent } from './approval-queue-list.component';

const row = (id: string, more: Partial<ApprovalRequestItem> = {}): ApprovalRequestItem => ({
  id, action_type: 'security.role_grant', payload: {}, requested_by: 'u-1', requested_at: '2026-12-20T09:00:00Z', status: 'pending',
  required_approvals: 1, row_version: 4, expires_at: '2026-12-27T09:00:00Z', executed_at: null, plan: null, step: 0,
  step_started_at: null, escalated_at: null, policy_id: null, ...more,
});

describe('ApprovalQueueListComponent', () => {
  function create(rows: ApprovalRequestItem[], post = vi.fn((_url: string, _body?: unknown) => of({}) as unknown)) {
    const get = vi.fn(() => of({ items: rows, total: rows.length, page: 1, page_size: 50 }));
    TestBed.configureTestingModule({ imports: [ApprovalQueueListComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(ApprovalQueueListComponent);
    fixture.detectChanges();
    return { fixture, get, post, page: fixture.componentInstance };
  }

  it('says what is asked in words and who asks by name', () => {
    const text: string = create([row('a')]).fixture.nativeElement.textContent;
    expect(text).toContain('name of u-1');
    expect(text).not.toContain('security.role_grant');
  });

  it('offers a person only to take back what they asked for themselves', () => {
    const { fixture, post, page } = create([row('a', { requested_by: 'u-9' })]);
    expect(fixture.nativeElement.querySelector('input[type="checkbox"]')).toBeNull();
    page.cancel(page.items()[0]);
    expect(post).toHaveBeenCalledWith('/api/v1/admin/approvals/a/cancel', { row_version: 4 });
  });

  it('declines with the reason that was given', () => {
    const { page, post } = create([row('a')]);
    page.askDecline(page.items()[0]);
    page.reason.set('  not needed  ');
    page.decline();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/approvals/a/decide', { decision: 'reject', row_version: 4, comment: 'not needed' });
  });

  it('decides the ticked ones together and marks the one that failed', () => {
    const post = vi.fn(() => of({ decided: 1, failed: 1, items: [{ id: 'a', status: 'approved', error: null }, { id: 'b', status: null, error: 'conflict' }] }));
    const { page } = create([row('a'), row('b')], post);
    page.pick(page.items()[0], true);
    page.pick(page.items()[1], true);
    page.decidePicked('approve');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/approvals/batch-decide', {
      decision: 'approve', items: [{ id: 'a', row_version: 4 }, { id: 'b', row_version: 4 }],
    });
    expect(Object.keys(page.problems())).toEqual(['b']);
    expect(page.picked().size).toBe(0);
  });

  it('says in words that an action did not work', () => {
    const { page } = create([row('a')], vi.fn(() => throwError(() => ({ kind: 'conflict', message: 'raw' }))));
    page.approve(page.items()[0]);
    expect(page.failed()).toBe('words for the error');
  });
});
