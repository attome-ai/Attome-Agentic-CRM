import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { type DeadLetterGroup, DeadLetterInboxComponent, type DeadLetterItem, trend } from './dead-letter-inbox.component';

const NOW = Date.parse('2026-10-23T12:00:00Z');
const GROUP: DeadLetterGroup = {
  cause_group: 'webhook:sub-1:timeout', source: 'webhook', step: 'sub-1', error_kind: 'timeout',
  count: 12, first_seen: '2026-10-20T08:00:00Z', last_seen: '2026-10-23T11:30:00Z', sample_message: 'webhook delivery timed out',
};
const JOBS: DeadLetterGroup = { ...GROUP, cause_group: 'jobs:calendar_sync:other', source: 'jobs', step: 'calendar_sync', error_kind: 'other', count: 1 };
const ITEM: DeadLetterItem = {
  source: 'webhook', id: 'd-1', step: 'sub-1', error_kind: 'timeout', cause_group: 'webhook:sub-1:timeout',
  message: 'webhook delivery timed out', first_seen: '2026-10-23T11:30:00Z', attempts: 8, payload_ref: null,
};

describe('DeadLetterInboxComponent', () => {
  async function open(preview: { outcome: string; reason: string | null } = { outcome: 'replayed', reason: null }) {
    const get = vi.fn((url: string, _query?: unknown) => of({ items: url.endsWith('/groups') ? [GROUP, JOBS] : [ITEM] }));
    const post = vi.fn((_url: string, _body: unknown) => of({ preview, queued: 11, rate_per_minute: 30, outcome: 'replayed', reason: null }));
    TestBed.configureTestingModule({ imports: [DeadLetterInboxComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(DeadLetterInboxComponent);
    const page = fixture.nativeElement as HTMLElement;
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    const press = async (selector: string) => { page.querySelector<HTMLButtonElement>(selector)?.click(); await settle(); };
    const write = async (selector: string, text: string) => {
      const field = page.querySelector<HTMLInputElement>(selector);
      if (field) field.value = text;
      field?.dispatchEvent(new Event('input'));
      await settle();
    };
    await settle();
    return { page, post, get, press, write };
  }

  it('names what failed and why, a job by its own name', async () => {
    const { page } = await open();
    const text = page.querySelector('[data-testid="dead-letters"]')?.textContent ?? '';
    expect(text).toContain('deadLetterInbox.sources.webhook');
    expect(text).toContain('deadLetterInbox.kinds.timeout');
    expect(text).toContain("Sync meetings with people's calendars");
  });

  it('runs a group again at the chosen speed, and never at an impossible one', async () => {
    const { page, post, press, write } = await open();
    await press('[data-replay="webhook:sub-1:timeout"]');
    await write('[data-testid="replay-rate"]', '601');
    expect(page.querySelector<HTMLButtonElement>('[data-testid="replay-go"]')?.disabled).toBe(true);
    await write('[data-testid="replay-rate"]', '30');
    await press('[data-testid="replay-go"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/dead-letters/groups/replay', { cause_group: 'webhook:sub-1:timeout', rate_per_minute: 30 });
    expect(page.querySelector('[role="status"]')?.textContent).toContain('11');
  });

  it('says so when the oldest item could not run', async () => {
    const { page, press } = await open({ outcome: 'refused', reason: 'a live job holds the same key' });
    await press('[data-replay="webhook:sub-1:timeout"]');
    await press('[data-testid="replay-go"]');
    expect(page.querySelector('[data-testid="replay-group"] [role="alert"]')?.textContent).toContain('a live job holds the same key');
  });

  it('gives an item up only with a reason', async () => {
    const { page, post, get, press, write } = await open();
    await press('[data-show="webhook:sub-1:timeout"]');
    expect(get).toHaveBeenCalledWith('/api/v1/admin/dead-letters', { group: 'webhook:sub-1:timeout', page_size: '200' });
    await press('[data-discard="d-1"]');
    expect(page.querySelector<HTMLButtonElement>('[data-testid="discard-go"]')?.disabled).toBe(true);
    await write('[data-testid="discard-reason"]', 'endpoint retired');
    page.querySelector<HTMLFormElement>('#give-up')?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(post).toHaveBeenCalledWith('/api/v1/admin/dead-letters/webhook/d-1/discard', { reason: 'endpoint retired' });
  });

  it('tells a new group from one that still fails and one that rests', () => {
    expect(trend(GROUP, NOW)).toBe('active');
    expect(trend({ ...GROUP, first_seen: '2026-10-23T06:00:00Z' }, NOW)).toBe('new');
    expect(trend({ ...GROUP, last_seen: '2026-10-22T06:00:00Z' }, NOW)).toBe('quiet');
  });
});
