import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { readerName } from './event-readers';
import { type ConsumerHealth, EventsMonitorComponent, isLagging } from './events-monitor.component';

const SEARCH: ConsumerHealth = {
  consumer: 'attome-search/index-drain', kind: 'internal', status: 'active', lag_events: 0, lag_seconds: 2,
  last_read_at: '2026-10-16T08:00:00Z', last_event_at: '2026-10-16T08:00:00Z', max_lag_hours: 720,
};
const FLOWS: ConsumerHealth = { ...SEARCH, consumer: 'attome-workflow/entry', lag_events: 40, lag_seconds: 900 };

describe('EventsMonitorComponent', () => {
  it('names the readers and puts those behind first', async () => {
    const get = vi.fn((_: string) => of({ items: [SEARCH, FLOWS] }));
    TestBed.configureTestingModule({ imports: [EventsMonitorComponent], providers: pageProviders({ get }) });
    const fixture = TestBed.createComponent(EventsMonitorComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(get).toHaveBeenCalledWith('/api/v1/admin/change-feed/consumers');
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')].map(row => row.textContent ?? '');
    expect(rows[0]).toContain('Start of flows');
    expect(rows[0]).toContain('eventsMonitor.states.behind');
    expect(rows[0]).toContain('15 min');
    expect(rows[1]).toContain('Search index');
    expect(rows[1]).toContain('eventsMonitor.states.active');
  });

  it('flags a reader past five minutes or expired, and keeps a code it has no words for', () => {
    expect([SEARCH, FLOWS, { ...SEARCH, status: 'expired' as const }].map(isLagging)).toEqual([false, true, true]);
    expect(readerName('acme/feed', 'en')).toBe('acme/feed');
  });
});
