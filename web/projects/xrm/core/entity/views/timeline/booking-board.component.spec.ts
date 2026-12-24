import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { BOOKING_WEEKS, BookingBoardComponent, spanGeometry } from './booking-board.component';

const SUNDAY = '2026-10-25';
const PROJECT = '01980000-0000-7000-8000-0000000000a1';

describe('spanGeometry (V4-T1)', () => {
  it('places days over the weeks shown', () => {
    // Week two of four; the last day counts.
    const g = spanGeometry('2026-11-01', '2026-11-07', SUNDAY, 28)!;
    expect(g.offset).toBeCloseTo(25, 5);
    expect(g.width).toBeCloseTo(25, 5);
    // An open end runs to the board's end; what ended before it is not shown.
    expect(spanGeometry('2026-11-01', null, SUNDAY, 28)!.width).toBeCloseTo(75, 5);
    expect(spanGeometry('2026-10-01', '2026-10-24', SUNDAY, 28)).toBeNull();
    expect(spanGeometry('2026-10-01', SUNDAY, SUNDAY, 28)).not.toBeNull();
  });
});

describe('BookingBoardComponent (V4-T1)', () => {
  let api: { get: ReturnType<typeof vi.fn> };
  let update: ReturnType<typeof vi.fn>;
  let create: ReturnType<typeof vi.fn>;
  const person = (id: string, name: string, over = false) => ({
    resource_id: id, resource_name: name, capacity_hours: 320, allocated_hours: over ? 400 : 160,
    actual_hours: 0, utilization_pct: over ? 125 : 50, over_allocated: over,
  });

  beforeEach(() => {
    api = { get: vi.fn((..._: unknown[]) => of({ items: [person('u-huda', 'Huda', true), person('u-omar', 'Omar')], total: 2, page: 1, page_size: 50 })) };
    update = vi.fn((..._: unknown[]) => of({ row_version: 5 }));
    create = vi.fn((..._: unknown[]) => of({ id: 'a-new', row_version: 1 }));
    const execute = vi.fn((p: { entity: string }) => of(p.entity === 'resource_allocation'
      ? { data: { records: [
        { id: 'a1', user_id: 'u-huda', regarding_entity: 'attome_project', regarding_id: PROJECT, allocation_percent: 100, start_date: `${SUNDAY}T00:00:00Z`, end_date: '2026-11-14T00:00:00Z', row_version: 4 },
        { id: 'a2', user_id: 'u-huda', regarding_entity: 'attome_project', regarding_id: 'other', allocation_percent: 25, start_date: '2026-11-01', end_date: '2026-11-07', row_version: 1 },
        { id: 'a-old', user_id: 'u-omar', allocation_percent: 50, start_date: '2026-09-01', end_date: '2026-09-30', row_version: 1 },
      ] } }
      : { data: { records: [{ user_id: 'u-omar', leave_start: '2026-11-01', leave_end: '2026-11-05' }] } }));
    TestBed.configureTestingModule({
      imports: [BookingBoardComponent],
      providers: [
        ...pageProviders(api),
        { provide: QueryService, useValue: { execute } },
        { provide: EntityService, useValue: { update, create, getSchema: () => of({ allowed_actions: ['create'] }) } },
      ],
    });
  });

  function render(project: string | null = PROJECT) {
    const fixture = TestBed.createComponent(BookingBoardComponent);
    fixture.componentRef.setInput('start', '2026-10-29');
    fixture.componentRef.setInput('weeks', 4);
    fixture.componentRef.setInput('projectId', project);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const row = (user: string) => root.querySelector(`[data-testid="bb-row"][data-user="${user}"]`) as HTMLElement;
    return {
      fixture, root, row, page: fixture.componentInstance,
      give: (booking: string, user: string) => {
        root.querySelector(`[data-booking="${booking}"]`)!.dispatchEvent(new Event('dragstart'));
        row(user).dispatchEvent(new Event('drop', { cancelable: true }));
        fixture.detectChanges();
      },
    };
  }

  it('opened as a route, inputs the address leaves out keep their defaults', () => {
    // withComponentInputBinding sets every input the address does not name to undefined.
    const fixture = TestBed.createComponent(BookingBoardComponent);
    fixture.componentRef.setInput('start', undefined);
    fixture.componentRef.setInput('weeks', undefined);
    fixture.detectChanges();
    const board = fixture.componentInstance;
    expect(board.weekStarts().length).toBe(BOOKING_WEEKS);
    expect(new Date(`${board.from()}T00:00:00Z`).getUTCDay()).toBe(0);
  });

  it('rows are people with their load, bars are bookings, leave is shaded', () => {
    const { root, row } = render();
    expect(api.get.mock.calls[0].slice(0, 2)).toEqual(['/api/v1/resources/capacity', { from: SUNDAY, to: '2026-11-21', page: '1', page_size: '50' }]);
    expect(row('u-huda').querySelector('[data-testid="bb-over"]')).not.toBeNull();
    expect(row('u-omar').querySelector('[data-testid="bb-over"]')).toBeNull();
    // A booking that ended before the board starts is not shown.
    expect(root.querySelector('[data-booking="a-old"]')).toBeNull();
    expect(row('u-omar').querySelector('[data-testid="bb-leave"]')).not.toBeNull();
  });

  // regression: a second booking in the same weeks stood on top of the first.
  it('shows every booking on its own line, with what it is for', () => {
    const { row } = render();
    const bars = [...row('u-huda').querySelectorAll<HTMLElement>('[data-testid="bb-bar"]')];
    expect(bars.map(b => b.style.getPropertyValue('--lane'))).toEqual(['0', '1']);
    expect(bars[0].textContent).toContain(`name of ${PROJECT}`);
    expect(bars[1].dataset['tone']).toBe('neutral');
  });

  it('moves a booking to another person with its row version', () => {
    const { give, row } = render();
    give('a1', 'u-omar');
    expect(update).toHaveBeenCalledWith('resource_allocation', 'a1', { user_id: 'u-omar' }, 4);
    expect(row('u-omar').querySelector('[data-booking="a1"]')).not.toBeNull();
  });

  it('a stale board is told so', () => {
    update.mockReturnValue(throwError(() => ({ status: 409, kind: 'version_conflict' })));
    const { give, root } = render();
    give('a1', 'u-omar');
    expect(root.querySelector('[data-testid="bb-message"]')?.textContent).toContain('bookingBoard.stale');
  });

  // regression: the booking named a record type that does not exist, so nothing found the project again.
  it('a click on a week books the person on the project', () => {
    const { fixture, row } = render();
    (row('u-omar').querySelector('[data-week="2026-11-08"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(create).toHaveBeenCalledWith('resource_allocation', {
      user_id: 'u-omar', regarding_entity: 'attome_project', regarding_id: PROJECT,
      allocation_percent: 50, start_date: '2026-11-08', end_date: '2026-11-14',
    });
    expect(row('u-omar').querySelector('[data-booking="a-new"]')).not.toBeNull();
  });

  it('without a project there is nothing to click', () => {
    const { root } = render(null);
    expect(root.querySelector('[data-testid="bb-cell"]')).toBeNull();
  });

  it('moves on by a week, and shows one team', () => {
    const { fixture, page } = render();
    page.shift(1);
    page.choose('t-1');
    fixture.detectChanges();
    expect(api.get.mock.calls.at(-1)![1]).toEqual({ from: '2026-11-01', to: '2026-11-28', page: '1', page_size: '50', team: 't-1' });
  });

  it('says so when the board cannot be loaded', () => {
    api.get.mockReturnValue(throwError(() => ({ status: 500 })));
    const { root } = render();
    expect(root.textContent).toContain('words for the error');
    expect(root.querySelector('[data-testid="bb-row"]')).toBeNull();
  });
});
