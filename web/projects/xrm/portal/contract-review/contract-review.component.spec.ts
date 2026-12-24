import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ContractReviewComponent, ReviewView } from './contract-review.component';

const VIEW: ReviewView = {
  contract_title: 'Service agreement', round: 2, expires_at: '2027-01-10T12:00:00Z',
  version: { version_no: 3, download_url: 'https://files.example/v3' },
  entries: [{ kind: 'comment', body: 'Clause 4 is too short.', file_name: null, created_at: '2026-12-20T10:00:00Z' }],
};
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('ContractReviewComponent (K5)', () => {
  async function open(view: unknown = of(VIEW), answer: unknown = of({ round: 2, version_id: null }), sure = true) {
    const get = vi.fn((_path: string): unknown => view);
    const post = vi.fn((_path: string, _body: Record<string, unknown>): unknown => answer);
    const confirm = vi.fn(async () => sure);
    TestBed.configureTestingModule({ providers: [...pageProviders({ get, post }), { provide: DialogService, useValue: { confirm } }] });
    const fixture = TestBed.createComponent(ContractReviewComponent);
    fixture.componentRef.setInput('token', 'link.sig');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const at = <T extends HTMLElement>(id: string) => root.querySelector<T>(`[data-testid="${id}"]`);
    return {
      get, post, confirm, root, at, page: fixture.componentInstance,
      settle: () => fixture.whenStable(),
      press: async (id: string) => {
        at(id)?.click();
        await vi.waitFor(() => expect(fixture.componentInstance.busy()).toBe(false));
        await fixture.whenStable();
      },
    };
  }

  // regression: the emailed review link led to no page at all.
  it('shows the version to read and what was said', async () => {
    const { get, root, at } = await open();
    expect(get).toHaveBeenCalledWith('/api/v1/contract/review/link.sig');
    expect(at('cr-file')?.getAttribute('href')).toBe('https://files.example/v3');
    expect(at('cr-entries')?.textContent).toContain('Clause 4 is too short.');
    expect(root.textContent).toContain('contractReview.lead 10 Jan 2027');
  });

  it('sends a comment and reads the review again', async () => {
    const { post, get, page, at, settle, press } = await open();
    page.comment.set(' And clause 5. ');
    await settle();
    await press('cr-say');
    expect(post).toHaveBeenCalledWith('/api/v1/contract/review/link.sig', { comment: 'And clause 5.' });
    expect(get).toHaveBeenCalledTimes(2);
    expect(at<HTMLTextAreaElement>('cr-comment')?.value).toBe('');
  });

  it('sends a version only after a question, and says that the review is over', async () => {
    const file = new File(['abc'], 'ours.docx');
    const kept = await open(of(VIEW), undefined, false);
    kept.page.chosen.set(file);
    await kept.settle();
    await kept.press('cr-send');
    expect(kept.confirm).toHaveBeenCalled();
    expect(kept.post).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    const sent = await open();
    sent.page.chosen.set(file);
    await sent.settle();
    sent.at('cr-send')?.click();
    await vi.waitFor(() => expect(sent.page.done()).toBe(true));
    await sent.settle();
    expect(sent.post.mock.calls[0][1]).toMatchObject({ file_name: 'ours.docx', content_base64: 'YWJj', content_type: expect.stringContaining('wordprocessingml') });
    expect(sent.at('cr-done')).not.toBeNull();
  });

  it('takes only what the server takes', async () => {
    const { page, at, settle } = await open();
    page['choose'](new File(['x'], 'photo.png'));
    await settle();
    expect(at('cr-error')?.textContent).toContain('contractReview.wrongKind');
    expect(page.chosen()).toBeNull();
  });

  it('says when the link is over', async () => {
    expect((await open(refused(404, 'not_found'))).at('cr-missing')).not.toBeNull();
  });
});
