import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, LiveChannel, LiveRecords } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { MAP_LIBRARY_LOADER } from '../map/points-map.component';
import {
  BoardJob, BoardTechnician, ResourceBoardComponent, barGeometry, boardHours, boardPoints, coordinate, lastKnownLocations,
} from './resource-board.component';

const DAY = '2026-10-26';
const at = (hour: number) => Date.parse(`${DAY}T00:00:00Z`) + hour * 3_600_000;

describe('barGeometry (I3-T1)', () => {
  it('places a job on the day, an hour long without an end', () => {
    const g = barGeometry(`${DAY}T13:00:00Z`, `${DAY}T15:00:00Z`, at(6), at(20))!;
    expect(g.offset).toBeCloseTo(50, 5);
    expect(g.width).toBeCloseTo((2 / 14) * 100, 5);
    expect(barGeometry(`${DAY}T13:00:00Z`, null, at(6), at(20))!.width).toBeCloseTo((1 / 14) * 100, 5);
    expect(barGeometry(null, null, at(6), at(20))).toBeNull();
    expect(barGeometry(`${DAY}T21:00:00Z`, null, at(6), at(20))).toBeNull();
  });
});

describe('boardHours', () => {
  const stretch = (from: number, to: number | null) => ({ start: new Date(at(from)).toISOString(), end: to === null ? null : new Date(at(to)).toISOString() });

  it('is the working day', () => {
    const hours = boardHours([stretch(9, 11)], at(0));
    expect([hours[0], hours.at(-1)]).toEqual([6, 19]);
  });

  // regression: a job before six or after eight in the evening was not on the board at all.
  it('is longer where a job starts before it or ends after it', () => {
    const hours = boardHours([stretch(4.5, 5), stretch(21, 23.25), stretch(23.5, null)], at(0));
    expect([hours[0], hours.at(-1)]).toEqual([4, 23]);
  });
});

describe('boardPoints (I3-T2)', () => {
  const job = (id: string, assignedTo: string | null, lat: number | null, lng: number | null): BoardJob =>
    ({ id, title: id, start: null, end: null, assignedTo, rowVersion: 1, lat, lng });
  const tech: BoardTechnician = { profileId: 't1', userId: 'u1', name: 'Huda', baseLat: 24.7, baseLng: 46.7 };

  it('places jobs at their sites and technicians at their bases', () => {
    const points = boardPoints([job('a', 'u1', 24.6, 46.6), job('b', null, 24.8, 46.8), job('c', null, null, 46)], [tech],
      name => `${name} base`);
    expect(points.map(p => [p.id, p.tone])).toEqual([['a', 'primary'], ['b', 'warning'], ['technician:t1', 'success']]);
    expect(points[2].label).toBe('Huda base');
    expect(boardPoints([job('d', null, 95, 0)], [], n => n)).toEqual([]);
  });

  it('shows a technician where they last checked in only with consent', () => {
    const last = lastKnownLocations([
      { owner_id: 'u1', location_consent: true, check_in_latitude: 24.9, check_in_longitude: 46.9 },
      { owner_id: 'u1', location_consent: true, check_in_latitude: 1, check_in_longitude: 1 },
      { owner_id: 'u2', location_consent: false, check_in_latitude: 24.1, check_in_longitude: 46.1 },
      { owner_id: 'u3', location_consent: true, check_in_latitude: null, check_in_longitude: 46.1 },
    ]);
    expect([...last.entries()]).toEqual([['u1', { lat: 24.9, lng: 46.9 }]]);
    const points = boardPoints([], [{ ...tech, lastLat: 24.9, lastLng: 46.9 }], n => `${n} base`, n => `${n} now`);
    expect(points.map(p => p.label)).toEqual(['Huda base', 'Huda now']);
  });

  it('reads a coordinate from a number or text', () => {
    expect(coordinate(24.5)).toBe(24.5);
    expect(coordinate('46.1')).toBe(46.1);
    expect(coordinate('')).toBeNull();
    expect(coordinate(null)).toBeNull();
    expect(coordinate('x')).toBeNull();
  });
});

describe('ResourceBoardComponent (I3-T1)', () => {
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
  let update: ReturnType<typeof vi.fn>;
  let execute: ReturnType<typeof vi.fn>;
  let technicians: unknown;
  let live: { watch: ReturnType<typeof vi.fn>; records: Subject<LiveRecords> };

  beforeEach(() => {
    api = {
      get: vi.fn((..._: unknown[]) => of({ work_order_id: 'wo2', rules: ['skills', 'hours'], candidates: [{ user_id: 'u-huda' }] })),
      post: vi.fn((..._: unknown[]) => of({
        assignments: [{ work_order_id: 'wo2', technician_id: 'u-huda', sequence: 1, start: `${DAY}T09:00:00Z`, end: `${DAY}T10:00:00Z`, travel_minutes: 12 }],
        unassigned: [],
      })),
    };
    update = vi.fn((..._: unknown[]) => of({ row_version: 8 }));
    live = { watch: vi.fn(() => () => undefined), records: new Subject<LiveRecords>() };
    technicians = of({ data: { records: [
      { id: 't1', name: 'Huda', user_ref: 'u-huda', base_latitude: 24.7, base_longitude: 46.7 },
      { id: 't2', name: 'Omar', user_ref: 'u-omar' },
    ] } });
    execute = vi.fn((p: { entity: string }) => {
      if (p.entity === 'activity') return throwError(() => ({ status: 404 }));
      if (p.entity === 'technician_profile') return technicians;
      return of({ data: { records: [
        { id: 'wo1', title: 'Boiler', scheduled_start: `${DAY}T08:00:00Z`, scheduled_end: `${DAY}T09:30:00Z`, assigned_to: 'u-omar', row_version: 3,
          site_latitude: '24.6', site_longitude: '46.6' },
        { id: 'wo2', title: 'AC repair', scheduled_start: `${DAY}T11:00:00Z`, scheduled_end: null, assigned_to: null, row_version: 7 },
      ] } });
    });
    TestBed.configureTestingModule({
      imports: [ResourceBoardComponent],
      providers: [
        ...pageProviders(api),
        { provide: QueryService, useValue: { execute } },
        { provide: EntityService, useValue: { update, getSchema: () => of({ allowed_actions: ['create'] }) } },
        { provide: LiveChannel, useValue: live },
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://api.test' } },
        // The map library never loads here: the panel is checked, not drawn.
        { provide: MAP_LIBRARY_LOADER, useValue: () => new Promise(() => undefined) },
      ],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(ResourceBoardComponent);
    fixture.componentRef.setInput('day', DAY);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return {
      fixture, root, page: fixture.componentInstance,
      find: (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`),
      row: (user: string) => root.querySelector<HTMLElement>(`[data-testid="rb-row"][data-user="${user}"]`)!,
      drag: (job: string, user: string) => {
        root.querySelector(`[data-job="${job}"]`)!.dispatchEvent(new Event('dragstart'));
        root.querySelector(`[data-testid="rb-row"][data-user="${user}"]`)!.dispatchEvent(new Event('drop', { cancelable: true }));
        fixture.detectChanges();
      },
    };
  }

  it('rows are technicians, bars are their jobs, and the rest wait aside', () => {
    const { row, find } = render();
    const bar = row('u-omar').querySelector<HTMLElement>('[data-job="wo1"]')!;
    expect(bar.style.getPropertyValue('inset-inline-start')).toMatch(/%$/);
    expect(row('u-huda').querySelector('[data-testid="rb-bar"]')).toBeNull();
    expect(find('rb-unassigned')?.textContent).toContain('AC repair');
  });

  it('a drop on a technician who fails the hard rules is refused, in words', () => {
    const { drag, find } = render();
    drag('wo2', 'u-omar');
    expect(api.get.mock.calls.map(call => call[0])).toContain('/api/v1/service/work-orders/wo2/candidates');
    expect(update).not.toHaveBeenCalled();
    expect(find('rb-message')?.textContent).toContain('resourceBoard.refused Omar resourceBoard.rule.skills and resourceBoard.rule.hours');
  });

  it('a drop on a candidate assigns with the row version', () => {
    const { drag, row } = render();
    drag('wo2', 'u-huda');
    expect(update).toHaveBeenCalledWith('work_order', 'wo2', { assigned_to: 'u-huda' }, 7);
    expect(row('u-huda').querySelector('[data-job="wo2"]')).not.toBeNull();
  });

  // regression: without a mouse nobody could be given a job.
  it('assigns without dragging, and lists only those who fit', () => {
    const { fixture, page, find } = render();
    find('rb-assign')!.click();
    fixture.detectChanges();
    const who = find('rb-who') as HTMLSelectElement;
    expect([...who.options].map(o => o.value)).toEqual(['', 'u-huda']);
    page.picked.set('u-huda');
    page.give();
    fixture.detectChanges();
    expect(update).toHaveBeenCalledWith('work_order', 'wo2', { assigned_to: 'u-huda' }, 7);
    expect(page.opened()).toBeNull();
  });

  it('a stale board is told so and reloads', () => {
    update.mockReturnValue(throwError(() => ({ status: 409, kind: 'version_conflict' })));
    const { drag, find } = render();
    const before = execute.mock.calls.length;
    drag('wo2', 'u-huda');
    expect(find('rb-message')?.textContent).toContain('resourceBoard.stale');
    expect(execute.mock.calls.length).toBe(before + 3);
  });

  it('moves a day at a time', () => {
    const { page, root, fixture } = render();
    page.shift(1);
    fixture.detectChanges();
    expect(page.date()).toBe('2026-10-27');
    expect(root.querySelector('[data-testid="period-name"]')?.textContent).toContain('27 October 2026');
    const jobs = execute.mock.calls.filter(c => c[0].entity === 'work_order').at(-1)![0];
    expect(jobs.filters.map((f: { value: string }) => f.value)).toEqual(['2026-10-27T00:00:00.000Z', '2026-10-28T00:00:00.000Z']);
  });

  it('starts by asking for a technician when there is none', () => {
    technicians = of({ data: { records: [] } });
    const { find, root } = render();
    expect(root.textContent).toContain('resourceBoard.noTechnicians');
    expect(find('rb-propose')).toBeNull();
  });

  it('says only that the app is missing where it is not installed', () => {
    technicians = throwError(() => ({ status: 404 }));
    const { find } = render();
    expect(find('app-missing')).not.toBeNull();
    expect(find('period-name')).toBeNull();
  });

  it('jobs and technicians with coordinates show on the map (I3-T2)', () => {
    const { root } = render();
    expect(root.querySelector('[data-testid="rb-map"] xrm-points-map')).not.toBeNull();
    expect(live.watch.mock.calls.map(c => c[0])).toEqual(['work_order', 'technician_profile', 'activity']);
  });

  it('a live work order change reloads the board once (I3-T2)', () => {
    vi.useFakeTimers();
    try {
      render();
      const before = execute.mock.calls.length;
      live.records.next({ changes: [{ entity: 'account', id: 'a1', op: 'update' }] });
      vi.advanceTimersByTime(1000);
      expect(execute.mock.calls.length).toBe(before);
      live.records.next({ changes: [{ entity: 'work_order', id: 'wo1', op: 'update' }] });
      live.records.next({ changes: [{ entity: 'work_order', id: 'wo2', op: 'update' }] });
      vi.advanceTimersByTime(1000);
      // One reload: the technicians, the work orders and the check-ins, once each.
      expect(execute.mock.calls.length).toBe(before + 3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('proposed visits are accepted or dropped, one by one or together', () => {
    const { fixture, find, row, page } = render();
    find('rb-propose')!.click();
    fixture.detectChanges();
    expect(api.post.mock.calls[0].slice(0, 2)).toEqual(['/api/v1/service/day-plans/propose', { date: DAY }]);
    expect(row('u-huda').querySelector('[data-testid="rb-ghost"]')).not.toBeNull();
    const visit = page.ghosts();
    find('rb-reject')!.click();
    expect(page.ghosts()).toEqual([]);
    page.ghosts.set(visit);
    fixture.detectChanges();
    find('rb-accept-all')!.click();
    fixture.detectChanges();
    expect(update).toHaveBeenCalledWith('work_order', 'wo2',
      { assigned_to: 'u-huda', scheduled_start: `${DAY}T09:00:00Z`, scheduled_end: `${DAY}T10:00:00Z` }, 7);
    expect(find('rb-ghost')).toBeNull();
  });
});
