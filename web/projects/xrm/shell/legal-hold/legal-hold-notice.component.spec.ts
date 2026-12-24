import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { LegalHoldNoticeComponent } from './legal-hold-notice.component';

const NOTICE = { matter_reference: 'Matter 42', notified_at: '2026-12-01T08:00:00Z', acknowledged_at: null, released_at: null };

describe('LegalHoldNoticeComponent (R4-T1)', () => {
  async function open(answers: unknown[]) {
    const get = vi.fn((_path: string): unknown => (answers.length > 1 ? answers.shift() : answers[0]));
    const post = vi.fn((_path: string, _body: unknown): unknown => of(null));
    TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(LegalHoldNoticeComponent);
    fixture.componentRef.setInput('id', 'h1');
    await fixture.whenStable();
    const at = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, get, post, at };
  }

  // regression: the emailed notice led to "page not found".
  it('tells what to keep, and takes the word that it was read', async () => {
    const { fixture, get, post, at } = await open([of(NOTICE), of({ ...NOTICE, acknowledged_at: '2026-12-02T08:00:00Z' })]);
    expect(get).toHaveBeenCalledWith('/api/v1/legal-holds/h1');
    expect(fixture.nativeElement.textContent).toContain('Matter 42');
    at('hold-acknowledge')?.click();
    await fixture.whenStable();
    await fixture.whenStable();
    expect(post).toHaveBeenCalledWith('/api/v1/legal-holds/h1/acknowledge', {});
    expect(at('hold-read')?.textContent).toContain('2 Dec 2026');
    expect(at('hold-acknowledge')).toBeNull();
  });

  it('asks for nothing once the hold has ended', async () => {
    const { at } = await open([of({ ...NOTICE, released_at: '2026-12-20T08:00:00Z' })]);
    expect(at('hold-released')).not.toBeNull();
    expect(at('hold-acknowledge')).toBeNull();
  });

  it('shows nobody else\'s notice', async () => {
    const { at } = await open([throwError(() => apiErrorOf(404, { error: 'not_found' }, null))]);
    expect(at('hold-missing')).not.toBeNull();
  });
});
