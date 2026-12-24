import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { ApprovalLinkPageComponent, ApprovalLinkView } from './approval-link-page.component';

const VIEW: ApprovalLinkView = {
  request_id: 'r-1', action_type: 'approval_process', title: 'Large discount', about: null, status: 'pending',
  requested_by_name: 'Sara Nasser', requested_at: '2026-10-23T09:00:00Z', reason: 'three-year deal',
  changes: [], decide_here: true, link_expires_at: '2026-10-26T09:00:00Z',
};

describe('ApprovalLinkPageComponent (M9-T3)', () => {
  function create(view: ApprovalLinkView | { status: number; kind: string } = VIEW, fragment: string | null = 'pid.secret') {
    const post = vi.fn((url: string, _body: unknown): unknown => {
      if (url.endsWith('/decide')) return of({ request_id: 'r-1', status: 'approved' });
      return 'request_id' in view ? of(view) : throwError(() => view);
    });
    TestBed.configureTestingModule({
      imports: [ApprovalLinkPageComponent],
      providers: [...pageProviders({ post }), { provide: ActivatedRoute, useValue: { snapshot: { fragment } } }],
    });
    const fixture = TestBed.createComponent(ApprovalLinkPageComponent);
    fixture.detectChanges();
    const find = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, post, find };
  }

  it('reads the request with the token from the fragment', () => {
    const { fixture, post } = create();
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/email-link', { token: 'pid.secret', locale: 'en-GB' });
    const text: string = fixture.nativeElement.textContent;
    for (const part of ['Large discount', 'three-year deal', 'Sara Nasser']) expect(text).toContain(part);
  });

  it('decides a low-risk request on the page', () => {
    const { fixture, post, find } = create();
    find('link-approve')?.click();
    expect(post).toHaveBeenCalledWith('/api/v1/approvals/email-link/decide', { token: 'pid.secret', decision: 'approve' });
    fixture.detectChanges();
    expect(find('link-done')?.textContent).toContain('approvalLink.done.approved');
  });

  it('sends a high-risk request to the signed-in request page', () => {
    const { find } = create({ ...VIEW, decide_here: false });
    expect(find('link-approve')).toBeNull();
    expect(find('link-open')?.getAttribute('href')).toBe('/xrm/my-work/approvals/r-1');
  });

  // negative: a link without its token asks the server nothing.
  it('says that the link does not work without a token', () => {
    const { post, find } = create(VIEW, null);
    expect(post).not.toHaveBeenCalled();
    expect(find('link-closed')?.textContent).toContain('approvalLink.ended.heading');
  });

  // negative: used and wrong links say so and lead to the person's own approvals.
  it.each([[409, 'used'], [401, 'ended']])('says why a link with status %i opens nothing', (status, why) => {
    const { find } = create({ status, kind: 'conflict' });
    expect(find('link-closed')?.textContent).toContain(`approvalLink.${why}.heading`);
    expect(find('link-closed')?.querySelector('a')?.getAttribute('href')).toBe('/xrm/my-work/approvals');
  });
});
