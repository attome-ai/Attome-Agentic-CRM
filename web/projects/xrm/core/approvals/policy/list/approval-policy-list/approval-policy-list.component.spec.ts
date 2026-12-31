import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalPolicy, ApprovalStep } from '../../../services/approvals-admin.service';
import { pageProviders } from '../../../../../testing/page-providers';
import { draftOf, stepOf } from '../../approval-steps.component';
import { ApprovalPolicyListComponent } from './approval-policy-list.component';

const STEP: ApprovalStep = { mode: 'any', threshold: null, approvers: ['owner'], sla_minutes: 2880, on_timeout: 'auto_reject' };

describe('approval rules', () => {
  // regression: saving a rule used to drop what its steps held beyond the form's own fields.
  it('keeps what a step holds beyond the form', () => {
    const stored = { ...STEP, requires_step_up: true, reminder_minutes: 60 } as ApprovalStep;
    expect(stepOf({ ...draftOf(stored), approvers: ['owner', 'user:u-1'] })).toEqual({ ...stored, approvers: ['owner', 'user:u-1'] });
  });

  // regression: "at least two of them" went to the server under a name it does not know.
  it('sends how many have to agree the way the server reads it', () => {
    expect(stepOf({ ...draftOf(null), approvers: ['role:r-1'], mode: 'nof_m', threshold: 2 })).toMatchObject({ mode: 'nof_m', threshold: 2 });
    expect(stepOf({ ...draftOf(null), approvers: ['role:r-1'], mode: 'all', threshold: 2 })).toMatchObject({ mode: 'all', threshold: null });
  });

  it('shows a time limit in its largest whole unit', () => {
    const time = (sla_minutes: number | null) => { const { time, unit } = draftOf({ ...STEP, sla_minutes }); return [time, unit]; };
    expect(time(2880)).toEqual([2, 'days']);
    expect(time(90)).toEqual([90, 'minutes']);
    expect(time(120)).toEqual([2, 'hours']);
    expect(time(null)).toEqual([null, 'days']);
  });

  function create(...items: ApprovalPolicy[]) {
    const post = vi.fn((_url: string, _body: unknown) => of({}));
    const put = vi.fn((_url: string, _body: unknown) => of({}));
    const get = vi.fn(() => of({ items, total: items.length, page: 1, page_size: 200 }));
    TestBed.configureTestingModule({ imports: [ApprovalPolicyListComponent], providers: pageProviders({ get, post, put }) });
    const fixture = TestBed.createComponent(ApprovalPolicyListComponent);
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, post, put };
  }

  it('asks for what is missing before it sends anything', () => {
    const { page, post } = create();
    page.edit(null);
    page.save();
    expect(page.problem()).toBe('approvalPolicies.needsWhat');
    page.action.set('billing.issue');
    page.save();
    expect(page.problem()).toBe('approvalPolicies.needsWho');
    expect(post).not.toHaveBeenCalled();
  });

  it('names a rule after what it is for when nobody named it', () => {
    const { page, post } = create();
    page.edit(null);
    page.action.set('billing.issue');
    page.steps.set([{ ...draftOf(null), approvers: ['owner'], time: 4, unit: 'hours' }]);
    page.save();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/approval-policies', {
      name: 'Billing issue', is_active: true, condition: '', action_type: 'billing.issue',
      plan: { steps: [{ mode: 'any', threshold: null, approvers: ['owner'], sla_minutes: 240, on_timeout: 'escalate' }] },
    });
  });

  // regression: an emptied condition was sent as nothing, which the server reads as "leave it as it is".
  it('takes a condition away that was emptied, and stays open while it is', () => {
    const { fixture, page, put } = create({
      id: 'p-1', name: 'Large amounts', is_active: true, action_type: 'billing.write_off', condition: 'amount > 10000', plan: { steps: [STEP] },
      row_version: 4, created_at: '2026-12-01T08:00:00Z', updated_at: '2026-12-01T08:00:00Z', created_by: 'u-1',
    });
    page.edit(page.items()[0]);
    fixture.detectChanges();
    page.condition.set(' ');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('details')?.open).toBe(true);
    page.save();
    expect(put).toHaveBeenCalledWith('/api/v1/admin/approval-policies/p-1', expect.objectContaining({ condition: '', row_version: 4 }));
  });
});
