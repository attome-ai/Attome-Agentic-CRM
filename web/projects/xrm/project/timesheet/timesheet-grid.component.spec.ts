import { TestBed } from '@angular/core/testing';
import { addDays } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ProjectService } from '../services/project.service';
import { TimesheetGridComponent } from './timesheet-grid.component';

const ME = 'u-1';
const SUNDAY = '2026-10-25';
const DAYS = Array.from({ length: 7 }, (_, i) => addDays(SUNDAY, i));

const record = (id: string, data: Record<string, unknown>, rowVersion = 1) => ({ id, data: { id, ...data }, row_version: rowVersion });

interface Setting {
  status?: string;
  owner?: string;
  away?: string[];
  awayFails?: boolean;
  sheet?: boolean;
  mayApprove?: boolean;
  /** No timesheet and no hours yet. */
  empty?: boolean;
}

describe('TimesheetGridComponent (V3-T1)', () => {
  function setUp(given: Setting = {}) {
    const timesheet = record('ts-1', { user_id: given.owner ?? ME, week_start_date: `${SUNDAY}T00:00:00Z`, status: given.status ?? 'draft', approved_by: given.status === 'approved' ? 'u-boss' : null });
    const entries = [
      record('e-1', { work_item_id: 'wi-1', entry_date: `${DAYS[1]}T00:00:00Z`, hours: 3 }, 4),
      record('e-2', { work_item_id: 'wi-1', entry_date: `${DAYS[2]}T00:00:00Z`, hours: '2.5' }),
    ];
    const entities = {
      get: vi.fn((..._: unknown[]) => of(timesheet)),
      list: vi.fn((entity: string, params: { filters: { field: string }[] }) => {
        if (entity === 'project_timesheet') return of({ data: given.empty ? [] : [timesheet] });
        return of({ data: given.empty && params.filters[0].field === 'timesheet_id' ? [] : entries });
      }),
      create: vi.fn((entity: string, _data?: unknown) => of({ id: `new-${entity}`, row_version: 1 })),
      update: vi.fn((..._: unknown[]) => of({ id: 'e-1', row_version: 5 })),
      delete: vi.fn((..._: unknown[]) => of(undefined)),
    };
    const api = {
      get: vi.fn(() => (given.awayFails ? throwError(() => ({ status: 403, kind: 'forbidden' })) : of({ user_id: ME, away: given.away ?? [] }))),
    };
    const answer = (status: string) => vi.fn((..._: unknown[]) => of({ timesheet_id: 'ts-1', status, approval_pending: false }));
    const project = { submitTimesheet: answer('submitted'), approveTimesheet: answer('approved'), rejectTimesheet: answer('rejected') };
    const confirm = vi.fn((..._: unknown[]) => Promise.resolve(true));
    TestBed.configureTestingModule({
      imports: [TimesheetGridComponent],
      providers: [
        ...pageProviders(api, ME),
        { provide: EntityService, useValue: entities },
        { provide: ProjectService, useValue: project },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => given.mayApprove ?? false } },
        { provide: DialogService, useValue: { confirm } },
      ],
    });
    const fixture = TestBed.createComponent(TimesheetGridComponent);
    if (given.sheet) fixture.componentRef.setInput('sheet', 'ts-1');
    else fixture.componentRef.setInput('week', DAYS[3]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const box = (day: string, item = 'wi-1') => root.querySelector<HTMLInputElement>(`[data-cell="${item}|${day}"]`);
    return {
      fixture, root, entities, project, confirm, box, page: fixture.componentInstance,
      type: (day: string, value: string) => {
        const at = box(day)!;
        at.value = value;
        at.dispatchEvent(new Event('change'));
        fixture.detectChanges();
      },
    };
  }

  it('shows a row per work item with its hours and totals', () => {
    const { root, box } = setUp();
    expect(root.querySelector('[data-row="wi-1"] th')?.textContent).toContain('name of wi-1');
    expect(box(DAYS[1])?.value).toBe('3');
    expect(root.querySelector('[data-row-total="wi-1"]')?.textContent?.trim()).toBe('5.5');
    expect(root.querySelector('[data-week-total]')?.textContent?.trim()).toBe('5.5');
  });

  it('marks leave days and takes no hours on them', () => {
    const { root, box } = setUp({ away: [DAYS[3]] });
    expect(root.querySelector(`[data-day="${DAYS[3]}"] [data-away]`)).not.toBeNull();
    expect(box(DAYS[3])).toBeNull();
    expect(box(DAYS[4])).not.toBeNull();
  });

  it('opens without leave when the availability check is refused', () => {
    const { root } = setUp({ awayFails: true });
    expect(root.querySelector('[data-away]')).toBeNull();
    expect(root.querySelector('[data-row="wi-1"]')).not.toBeNull();
  });

  it('changes, adds and removes entries as hours are typed', () => {
    const { entities, type, root } = setUp();
    type(DAYS[1], '4');
    expect(entities.update).toHaveBeenCalledWith('project_time_entry', 'e-1', { hours: 4 }, 4);
    type(DAYS[1], '4.5');
    // The version the first change answered with, not the one the page was opened with.
    expect(entities.update).toHaveBeenLastCalledWith('project_time_entry', 'e-1', { hours: 4.5 }, 5);
    type(DAYS[4], '1.5');
    expect(entities.create).toHaveBeenCalledWith('project_time_entry', { timesheet_id: 'ts-1', work_item_id: 'wi-1', user_id: ME, entry_date: DAYS[4], hours: 1.5 });
    type(DAYS[2], '');
    expect(entities.delete).toHaveBeenCalledWith('project_time_entry', 'e-2');
    expect(root.querySelector('[data-week-total]')?.textContent?.trim()).toBe('6');
  });

  // regression: every box was locked while one was saved, so whoever typed fast lost their place.
  it('takes the next hours while the first are still being saved, and writes them one by one', () => {
    const { entities, fixture, page, root, type } = setUp({ empty: true });
    const made = new Subject<{ id: string; row_version: number }>();
    entities.create.mockImplementationOnce(() => made as never);
    page.add({ value: 'wi-1', label: 'Design' });
    fixture.detectChanges();
    type(DAYS[1], '2');
    type(DAYS[2], '3');
    expect(entities.create.mock.calls.map(c => c[0])).toEqual(['project_timesheet']);
    expect(root.querySelector('[data-week-total]')?.textContent?.trim()).toBe('5');
    expect(root.querySelector('[data-testid="ts-saving"]')?.textContent).toContain('xrmForm.saving');
    made.next({ id: 'ts-new', row_version: 1 });
    made.complete();
    fixture.detectChanges();
    expect(entities.create.mock.calls.slice(1).map(c => (c[1] as { timesheet_id: string }).timesheet_id)).toEqual(['ts-new', 'ts-new']);
    expect(root.querySelector('[data-testid="ts-saving"]')?.textContent).toContain('xrmForm.saved');
  });

  it('refuses hours outside a day, and shows the saved ones again', () => {
    const { entities, type, box, root } = setUp();
    type(DAYS[1], '25');
    expect(entities.update).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="ts-said"]')?.textContent).toContain('timesheetGrid.invalidHours 24');
    expect(box(DAYS[1])?.value).toBe('3');
  });

  it('puts the week before\'s work items on an empty week', () => {
    const { root, fixture, entities } = setUp({ empty: true });
    expect(root.querySelector('table')).toBeNull();
    (root.querySelector('[data-testid="ts-repeat"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const asked = entities.list.mock.calls.at(-1)![1] as unknown as { filters: { value: string }[] };
    expect(asked.filters.map(f => f.value)).toEqual([ME, '2026-10-18', '2026-10-24']);
    expect(root.querySelector('[data-row="wi-1"]')).not.toBeNull();
    expect(root.querySelector('[data-week-total]')?.textContent?.trim()).toBe('0');
  });

  it('submits the week', () => {
    const { root, project } = setUp();
    (root.querySelector('[data-submit]') as HTMLButtonElement).click();
    expect(project.submitTimesheet).toHaveBeenCalledWith('ts-1');
  });

  it('a submitted week can only be read, a rejected one is open again and says so', () => {
    const waiting = setUp({ status: 'submitted' });
    expect(waiting.root.querySelector('input')).toBeNull();
    expect(waiting.root.querySelector('[data-row="wi-1"]')?.textContent).toContain('2.5');
    expect(waiting.root.querySelector('[data-submit]')).toBeNull();
    TestBed.resetTestingModule();
    const rejected = setUp({ status: 'rejected' });
    expect(rejected.box(DAYS[1])).not.toBeNull();
    expect(rejected.root.textContent).toContain('timesheetGrid.sentBack');
  });

  it('shows somebody else\'s timesheet with its hours, and decides it', async () => {
    const { root, project, confirm, entities, fixture } = setUp({ sheet: true, owner: 'u-2', status: 'submitted', mayApprove: true });
    expect(root.querySelector('h1')?.textContent).toContain('timesheetGrid.titleOf name of u-2');
    expect(root.querySelector('[data-row="wi-1"]')?.textContent).toContain('2.5');
    expect(entities.get).toHaveBeenCalledTimes(1);
    (root.querySelector('[data-reject]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalled();
    expect(project.rejectTimesheet).toHaveBeenCalledWith('ts-1');
    (root.querySelector('[data-approve]') as HTMLButtonElement).click();
    expect(project.approveTimesheet).toHaveBeenCalledWith('ts-1');
  });

  // negative: without the right to approve there is nothing to press.
  it('offers no decision to whoever may not take it', () => {
    const { root } = setUp({ sheet: true, owner: 'u-2', status: 'submitted' });
    expect(root.querySelector('[data-approve], [data-reject], [data-submit]')).toBeNull();
  });
});
