import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MenuService } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { ApprovalDetail, ApprovalRequestPageComponent } from './request-page.component';

const DETAIL: ApprovalDetail = {
  id: 'r-1',
  action_type: 'approval_process.change',
  title: 'Discount above 20%',
  status: 'pending',
  step: 0,
  step_count: 2,
  requested_by: 'u-1',
  requested_by_name: 'sara',
  requested_at: '2026-10-23T09:00:00Z',
  expires_at: '2026-10-30T09:00:00Z',
  executed_at: null,
  row_version: 3,
  reason: 'Strategic customer, three-year deal',
  regarding_entity: 'opportunity',
  regarding_id: 'o-1',
  changes: [{ attribute: 'discount', from: '15', to: 25 }],
  payload: {},
  can_decide: true,
  decisions: [{
    approver_id: 'u-2', approver_name: 'omar', decided_by: null, step: 0,
    decision: 'approved', comment: 'fine by sales', decided_at: '2026-10-23T10:00:00Z',
  }],
};

describe('ApprovalRequestPageComponent (M9-T4)', () => {
  function create(detail: ApprovalDetail | { status: number; kind: string } = DETAIL, opens: string[] = []) {
    const get = vi.fn((url: string): unknown => url.endsWith('/recommendations') ? of({ items: [] })
      : 'id' in detail ? of(detail) : throwError(() => detail));
    const post = vi.fn((_url: string, _body: unknown) => of({ id: 'r-2' }));
    TestBed.configureTestingModule({ imports: [ApprovalRequestPageComponent], providers: [
      ...pageProviders({ get, post }), { provide: MenuService, useValue: { pages: () => opens.map(route => ({ route, name: route })) } },
    ] });
    const fixture = TestBed.createComponent(ApprovalRequestPageComponent);
    fixture.componentRef.setInput('id', 'r-1');
    fixture.detectChanges();
    const find = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, get, post, find, page: fixture.componentInstance };
  }

  it('shows what is asked, about which record, by whom and why', () => {
    const { fixture } = create();
    const text: string = fixture.nativeElement.textContent;
    for (const part of ['Discount above 20%', 'name of o-1', 'sara', 'Strategic customer, three-year deal']) expect(text).toContain(part);
  });

  it('shows each change as now and after', () => {
    const { fixture } = create();
    const cells = [...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-attribute="discount"] td')].map(td => td.textContent?.trim());
    expect(cells).toEqual(['Discount', '15', '25']);
  });

  // regression: whoever approved an erasure was not told how much it erases.
  it('says how many records an erasure empties, and leads to them whoever may open that page', () => {
    const erasure = (records: number) => ({ ...DETAIL, action_type: 'dsr.fulfill_erasure', changes: [], payload: { request_id: 'd-1', scopes: [], records } });
    const page = create(erasure(40), ['/xrm/admin/data-protection/dsr']);
    expect(page.find('rq-erases')?.textContent).toContain('dataRequests.eraseText 40 40');
    expect(page.find('rq-erases')?.querySelector('a')?.getAttribute('href')).toBe('/xrm/admin/data-protection/dsr?id=d-1');
    TestBed.resetTestingModule();
    const other = create(erasure(0));
    expect(other.find('rq-erases')?.textContent).toContain('dataRequests.eraseListsText');
    expect(other.find('rq-erases')?.querySelector('a')).toBeNull();
    TestBed.resetTestingModule();
    expect(create().find('rq-erases')).toBeNull();
  });

  it('lists the decisions so far with their comments', () => {
    const decision: HTMLElement | null = create().fixture.nativeElement.querySelector('[data-decision="approved"]');
    expect(decision?.textContent).toContain('omar');
    expect(decision?.textContent).toContain('fine by sales');
  });

  it('decides with the row version and a trimmed comment', () => {
    const { page, post, find } = create();
    page.comment.set('  ok  ');
    find('rq-approve')?.click();
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/r-1/decide', { decision: 'approve', row_version: 3, comment: 'ok' });
  });

  // negative: only somebody who may decide is offered the decision.
  it('offers no decision to someone who may not decide', () => {
    expect(create({ ...DETAIL, can_decide: false }).find('rq-decide')).toBeNull();
  });

  it('lets the person who asked take a waiting request back', () => {
    const { post, find } = create({ ...DETAIL, requested_by: 'u-9', can_decide: false });
    find('rq-recall')?.click();
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/r-1/recall', {}, { ifMatch: 3 });
  });

  // negative: nobody takes back what somebody else asked for.
  it('offers no recall to someone who did not submit the request', () => {
    expect(create().find('rq-recall')).toBeNull();
  });

  it('sends a corrected request again in the kind it was asked for with, and opens the new one', () => {
    const { post, page } = create({ ...DETAIL, requested_by: 'u-9', status: 'recalled', payload: { process_id: 'p', changes: { discount: 25 } } });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    page.correct('discount', '18');
    page.resubmit(page.detail()!);
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/r-1/resubmit', { payload: { process_id: 'p', changes: { discount: 18 } } });
    expect(navigate).toHaveBeenCalledWith(['/xrm/my-work/approvals', 'r-2']);
  });

  it('says plainly that a request is not there', () => {
    expect(create({ status: 404, kind: 'not_found' }).fixture.nativeElement.textContent).toContain('approvalRequest.gone');
  });
});
