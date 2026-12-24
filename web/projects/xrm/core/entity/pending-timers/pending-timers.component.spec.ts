import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { PendingTimer, PendingTimersComponent, PendingTimersPageComponent } from './pending-timers.component';

const CASE = '0198c0de-0000-7000-8000-000000000001';
const TIMER: PendingTimer = {
  id: 't1', kind: 'service.escalation', target_entity: 'case', target_id: CASE,
  run_id: null, due_at: '2026-10-20T08:00:00Z', created_at: '2026-10-19T08:00:00Z',
};

describe('PendingTimersComponent (M10-T4)', () => {
  function setUp(items: PendingTimer[]) {
    const get = vi.fn((_path: string, _query?: unknown) => of({ items, total: items.length, page: 1, page_size: 200 }));
    TestBed.configureTestingModule({ providers: pageProviders({ get }) });
    return get;
  }

  it('lists what will happen to a record, and when', async () => {
    const get = setUp([TIMER]);
    const fixture = TestBed.createComponent(PendingTimersComponent);
    fixture.componentRef.setInput('entity', 'case');
    fixture.componentRef.setInput('recordId', CASE);
    await fixture.whenStable();
    expect(get.mock.calls[0][0]).toBe(`/api/v1/case/${CASE}/timers`);
    expect(fixture.nativeElement.querySelector('[data-pending-timer="t1"]').textContent).toContain('Escalation');
  });

  it('shows nothing on a record without timers', async () => {
    setUp([]);
    const fixture = TestBed.createComponent(PendingTimersComponent);
    fixture.componentRef.setInput('entity', 'case');
    fixture.componentRef.setInput('recordId', CASE);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-pending-timers]')).toBeNull();
  });

  it('lists every timer, with its record by name, for administrators', async () => {
    const get = setUp([TIMER, { ...TIMER, id: 't2', kind: 'flow.wait_for_reply', target_entity: null, target_id: null }]);
    const fixture = TestBed.createComponent(PendingTimersPageComponent);
    await fixture.whenStable();
    expect(get.mock.calls[0][0]).toBe('/api/v1/admin/timers');
    const text = (fixture.nativeElement as HTMLElement).querySelector('tbody')!.textContent!;
    expect(text).toContain(`name of ${CASE}`);
  });

  it('writes a kind without a name of its own in words', async () => {
    setUp([{ ...TIMER, kind: 'flow.wait_for_reply' }]);
    const lang = TestBed.inject(LangService);
    vi.spyOn(lang, 'translate').mockImplementation((key: string) => key);
    const fixture = TestBed.createComponent(PendingTimersPageComponent);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('tbody').textContent).toContain('Wait for reply');
  });

  it('says when the list cannot be read, and tries again', async () => {
    const get = setUp([TIMER]);
    get.mockReturnValueOnce(throwError(() => ({ kind: 'network' })));
    const fixture = TestBed.createComponent(PendingTimersPageComponent);
    await fixture.whenStable();
    expect(fixture.componentInstance.error()).not.toBe('');
    fixture.componentInstance.load();
    await fixture.whenStable();
    expect(fixture.componentInstance.timers()?.length).toBe(1);
  });
});
