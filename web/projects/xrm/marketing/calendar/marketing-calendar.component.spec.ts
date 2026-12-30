import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CalendarCampaign, MarketingCalendarComponent, budgetRows, entriesForMonth, monthRange,
} from './marketing-calendar.component';
import { pageProviders } from '../../testing/page-providers';

const launch: CalendarCampaign = {
  id: 'c1', name: 'Ramadan launch', type: 'email', status: 'active',
  start: '2026-03-02', end: '2026-03-28', budget: 10000,
};

describe('marketing calendar helpers (E29-T1)', () => {
  it('knows the days of a month', () => {
    expect(monthRange(2026, 2)).toEqual({ first: '2026-02-01', last: '2026-02-28' });
    expect(monthRange(2028, 2).last).toBe('2028-02-29');
  });

  it('places campaign starts, ends and events on their days', () => {
    const entries = entriesForMonth(
      [launch, { ...launch, id: 'c2', name: 'Earlier', start: '2026-02-01', end: '2026-03-05' }],
      [{ id: 'e1', name: 'Expo', nameAr: 'المعرض', start: '2026-03-10T09:00:00Z', campaignId: 'c1' }],
      '2026-03-01', '2026-03-31',
    );
    expect(entries.map(e => `${e.day} ${e.kind} ${e.label}`)).toEqual([
      '2026-03-02 campaign_start Ramadan launch',
      '2026-03-05 campaign_end Earlier',
      '2026-03-10 event Expo',
      '2026-03-28 campaign_end Ramadan launch',
    ]);
  });

  it('sets budget against the lines that name the campaign', () => {
    const rows = budgetRows([launch, { ...launch, id: 'c3', name: 'No budget', budget: null }], [
      { campaignCode: 'C1', amount: 6000, actual: 4000 },
      { campaignCode: 'Ramadan Launch ', amount: 4000, actual: 7000 },
      { campaignCode: 'no budget', amount: 500, actual: 200 },
      { campaignCode: 'other', amount: 999, actual: 999 },
    ]);
    expect(rows[0]).toMatchObject({ planned: 10000, actual: 11000, remaining: -1000 });
    // Without its own budget, the planned lines are the budget.
    expect(rows[1]).toMatchObject({ budget: null, planned: 500, actual: 200, remaining: 300 });
  });
});

describe('MarketingCalendarComponent (E29-T1)', () => {
  const entities = { list: vi.fn(), getSchema: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    entities.getSchema.mockReturnValue(of({ fields: [], allowed_actions: ['create'] }));
    entities.list.mockImplementation((entity: string) => {
      if (entity === 'campaign') {
        return of({ data: [{ id: 'c1', data: { name: 'Ramadan launch', start_date: '2026-03-02', end_date: '2026-03-28', budget: '10000' } }] });
      }
      if (entity === 'marketing_event') {
        return of({ data: [{ id: 'e1', data: { name: 'Expo', name_ar: 'المعرض', starts_at: '2026-03-10T09:00:00Z' } }] });
      }
      // No finance pack on this deployment.
      return throwError(() => ({ kind: 'not_found', message: 'no entity' }));
    });
    TestBed.configureTestingModule({
      imports: [MarketingCalendarComponent],
      providers: [...pageProviders({ get: vi.fn(() => of({ items: [] })) }), { provide: EntityService, useValue: entities }],
    });
  });

  function render(month = '2026-03') {
    const fixture = TestBed.createComponent(MarketingCalendarComponent);
    fixture.componentInstance.month.set(month);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows the month and the budget without the finance pack', () => {
    const { el } = render();
    expect(el.querySelector('[data-testid="period-name"]')?.textContent).toContain('March 2026');
    expect(el.querySelector('[data-day="2026-03-10"] [data-entry="e1"]')?.textContent).toContain('Expo');
    expect(el.querySelector('[data-day="2026-03-02"] a')?.getAttribute('href')).toBe('/xrm/entity/campaign/form?id=c1');
    expect(el.querySelectorAll('[data-entry]').length).toBe(3);
    expect(el.querySelector('[data-testid="mc-budget"] tbody tr')?.textContent).toContain('10,000');
  });

  it('does not draw a month without its events when those could not be read', () => {
    const usual = entities.list.getMockImplementation()!;
    entities.list.mockImplementation((entity: string, ...rest: unknown[]) => (entity === 'marketing_event' ? throwError(() => ({ kind: 'internal', message: 'x' })) : usual(entity, ...rest)));
    const { el } = render();
    expect(el.querySelector('[data-day="2026-03-10"] [data-entry]')).toBeNull();
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
  });

  // regression: a month with nothing in it was one line of text instead of a calendar.
  it('draws the month also when nothing is planned', () => {
    const { el } = render('2026-05');
    expect(el.querySelectorAll('[data-day]').length).toBe(42);
    expect(el.querySelector('[data-testid="month-empty"]')).not.toBeNull();
  });

  it('asks for the next month', () => {
    const { fixture, el } = render();
    el.querySelector<HTMLButtonElement>('[data-testid="period-on"]')!.click();
    fixture.detectChanges();
    const campaignCalls = entities.list.mock.calls.filter(c => c[0] === 'campaign');
    expect(campaignCalls.at(-1)?.[1].filters[0]).toEqual({ field: 'start_date', op: 'lte', value: '2026-04-30' });
  });
});
