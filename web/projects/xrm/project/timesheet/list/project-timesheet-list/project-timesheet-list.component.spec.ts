import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { ProjectService } from '../../../services/project.service';
import { ProjectTimesheetListComponent } from './project-timesheet-list.component';

const ME = 'u-1';

describe('ProjectTimesheetListComponent', () => {
  let execute: ReturnType<typeof vi.fn>;
  let groups: ReturnType<typeof vi.fn>;
  let project: Record<'submitTimesheet' | 'approveTimesheet' | 'rejectTimesheet', ReturnType<typeof vi.fn>>;
  let mayApprove: boolean;
  let sure: boolean;

  beforeEach(() => {
    mayApprove = true;
    sure = true;
    const sheet = (id: string, person: string, status: string) =>
      ({ id, user_id: person, week_start_date: '2026-10-25T00:00:00Z', status, approved_by: status === 'approved' ? 'u-boss' : null, approved_at: status === 'approved' ? '2026-11-02T08:00:00Z' : null });
    execute = vi.fn((..._: unknown[]) => of({ data: { records: [sheet('t1', ME, 'draft'), sheet('t2', 'u-2', 'submitted'), sheet('t3', ME, 'submitted'), sheet('t4', 'u-2', 'approved')], total: 4 } }));
    groups = vi.fn((spec: { entity: string }) => of(spec.entity === 'project_timesheet'
      ? [{ keys: { status: 'draft' }, values: { n: 1 } }, { keys: { status: 'submitted' }, values: { n: 2 } }, { keys: { status: 'approved' }, values: { n: 1 } }]
      : [{ keys: { timesheet_id: 't1' }, values: { hours: '7.5' } }, { keys: { timesheet_id: 't2' }, values: { hours: 40 } }]));
    const answer = () => vi.fn((..._: unknown[]) => of({ status: 'x', approval_pending: false }));
    project = { submitTimesheet: answer(), approveTimesheet: answer(), rejectTimesheet: answer() };
    TestBed.configureTestingModule({
      imports: [ProjectTimesheetListComponent],
      providers: [
        ...pageProviders({}, ME),
        { provide: QueryService, useFactory: () => ({ execute, groups }) },
        { provide: ProjectService, useFactory: () => project },
        { provide: AccessService, useFactory: () => ({ ready: () => of(undefined), hasPrivilege: () => mayApprove }) },
        { provide: DialogService, useValue: { confirm: () => Promise.resolve(sure) } },
      ],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(ProjectTimesheetListComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return { fixture, root, page: fixture.componentInstance, lines: () => [...root.querySelectorAll<HTMLElement>('tbody tr')] };
  }

  // regression: people were eight characters of an id, and an approver could not see how many hours they approve.
  it('says who, which week and how many hours', () => {
    const { lines, root } = render();
    const second = lines()[1];
    expect(second.textContent).toContain('name of u-2');
    expect(second.textContent).toContain('40');
    expect(second.querySelector('a')?.getAttribute('href')).toContain('/xrm/project/timesheet/week?sheet=t2');
    expect(root.querySelector('[data-state="submitted"]')?.textContent).toContain('2');
  });

  it('submits one\'s own draft and decides somebody else\'s week, never one\'s own', () => {
    const { lines } = render();
    const buttons = lines().map(line => [...line.querySelectorAll('button')].map(b => Object.keys(b.dataset)[0]));
    expect(buttons).toEqual([['submit'], ['approve', 'reject'], [], []]);
    (lines()[0].querySelector('[data-submit]') as HTMLButtonElement).click();
    expect(project.submitTimesheet).toHaveBeenCalledWith('t1');
  });

  // negative: the server refuses them too.
  it('offers no decision without the right to approve', () => {
    mayApprove = false;
    const { root } = render();
    expect(root.querySelector('[data-approve]')).toBeNull();
  });

  it('asks before it rejects', async () => {
    sure = false;
    const { page, fixture } = render();
    await page.reject(page.rows()![1]);
    expect(project.rejectTimesheet).not.toHaveBeenCalled();
    sure = true;
    await page.reject(page.rows()![1]);
    fixture.detectChanges();
    expect(project.rejectTimesheet).toHaveBeenCalledWith('t2');
  });

  it('shows one state, from its first page', () => {
    const { page, root, fixture } = render();
    page.page.set(3);
    (root.querySelector('[data-state="submitted"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(execute.mock.calls.at(-1)![0]).toMatchObject({ page: 1, filters: [{ field: 'status', op: 'eq', value: 'submitted' }] });
  });

  it('still lists the weeks when the hours may not be read, and says when nothing can be', () => {
    groups.mockReturnValue(throwError(() => ({ status: 403 })));
    expect(render().lines()).toHaveLength(4);
    execute.mockReturnValue(throwError(() => ({ status: 500 })));
    expect(render().root.textContent).toContain('words for the error');
  });
});
