import { LangService } from '@attome/base';
import { TestBed } from '@angular/core/testing';
import type { WritableSignal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import { AiWorkShareComponent } from './ai-work-share.component';
import type { ProcessShare } from './ai-work-share.service';

const share = (over: Partial<ProcessShare> = {}): ProcessShare => ({
  process_key: 'service.ticket_resolved', label: 'Requests solved', label_ar: 'الطلبات المنجزة', done_by_agent: 1, done_by_person: 3, handed_between: 1, share: 0.25,
  days: [{ day: '2026-12-22', done_by_agent: 0, done_by_person: 1, handed_between: 0 }, { day: '2026-12-23', done_by_agent: 1, done_by_person: 2, handed_between: 1 }], ...over,
});
const EVENTS = 'work-share/service.ticket_resolved/events';

async function open(items: ProcessShare[], days?: string, language?: string) {
  const stub = adminPage('/api/v1/admin/ai/', { 'work-share': { items }, [EVENTS]: { items: [{ id: 'e1', entity: 'service_ticket', record_id: 't1', at: '2026-12-23T09:00:00Z', agent_session_id: 's1' }], next_cursor: null } });
  if (language) (TestBed.inject(LangService).current as WritableSignal<string>).set(language);
  return { ...stub, ...await openInTest(AiWorkShareComponent, { days }) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Work done by agents', () => {
  it('shows the share of agents in each kind of work, today with it', async () => {
    const page = await open([share(), share({ process_key: 'sales.quote', label: 'Quotes sent', share: null, days: [] })], '7');
    expect(page.asked).toContainEqual(['work-share', { from: '2026-12-18', to: '2026-12-24' }]);
    expect(page.text('[data-share]')).toBe('25%');
    expect(page.rows('share-days')[0]).toMatch(/23 Dec 2026.*1.*2.*1/);
    await page.press('[data-object="sales.quote"]');
    // Nothing was done: no share, rather than none of it.
    expect(page.text('[data-share]')).toBe('—');
    expect(page.has('[data-testid="share-days"]')).toBe(false);
  });

  it('opens the records an agent finished on a day', async () => {
    const page = await open([share()]);
    expect(page.page.querySelectorAll('[data-by="agent"]')).toHaveLength(1);
    await page.press('[data-by="agent"]');
    expect(page.asked.at(-1)).toEqual([EVENTS, { day: '2026-12-23', by: 'agent' }]);
    expect(page.find('[data-testid="behind-rows"] a').getAttribute('href')).toBe('/xrm/entity/service_ticket/form?id=t1');
  });

  it('names the work in the reader’s language', async () => {
    expect((await open([share()], undefined, 'ar')).text('.with-list h2')).toBe('الطلبات المنجزة');
  });

  it('leads to what is counted while nothing is', async () => {
    expect((await open([])).find('base-message a').getAttribute('href')).toBe('/xrm/entity/ai_work_measure/list');
  });
});
