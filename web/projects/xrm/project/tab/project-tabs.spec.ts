import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ProjectService, WorkItemRollupRow } from '../services/project.service';
import { ProjectOverviewTabComponent } from './project-overview-tab/project-overview-tab.component';
import { ProjectWorkPlanTabComponent, planLines } from './project-work-plan-tab/project-work-plan-tab.component';

const item = (id: string, parent: string | null, sequence: number | null, more: Partial<WorkItemRollupRow> = {}): WorkItemRollupRow => ({
  id, name: `Item ${id}`, parent_work_item_id: parent, item_type: 'task', status: 'in_progress', owner_id: null, start_date: null, due_date: null,
  sequence, points_own: 1, points_completed: 1, points_total: 4, points_blocked: 0, progress_pct: 25, is_critical_path: false, ...more,
} as WorkItemRollupRow);

const PLAN = [item('b', null, 2), item('a', null, 1), item('a2', 'a', null), item('a1', 'a', 1), item('lost', 'gone', 3)];

describe('planLines', () => {
  it('lists each item under its parent, in order', () => {
    expect(planLines(PLAN, new Set()).map(line => [line.item.id, line.level, line.open])).toEqual([
      ['a', 1, true], ['a1', 2, null], ['a2', 2, null], ['b', 1, null], ['lost', 1, null],
    ]);
  });

  it('leaves out what is under a closed item', () => {
    expect(planLines(PLAN, new Set(['a'])).map(line => line.item.id)).toEqual(['a', 'b', 'lost']);
  });
});

describe('the tabs of a project', () => {
  function setUp(project: Partial<Record<keyof ProjectService, unknown>>) {
    TestBed.configureTestingModule({
      imports: [ProjectOverviewTabComponent, ProjectWorkPlanTabComponent],
      providers: [
        ...pageProviders({}),
        { provide: ProjectService, useValue: project },
        { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: ['create'] }), list: () => of({ data: [] }) } },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => true } },
        { provide: DialogService, useValue: { confirm: () => Promise.resolve(true) } },
      ],
    });
  }

  const SUMMARY = {
    project_id: 'p1', health: 'green', weighted_progress_pct: 40, points_completed: 4, points_total: 10, points_blocked: 0, work_items_done: 2, work_items_actionable: 5,
    budget_amount: 1000, budget_consumed: 250, budget_consumed_pct: 25, actual_cost: null, open_risks_total: 3, open_risks_critical: 1,
    pending_change_requests_total: 1, pending_change_requests_customer_facing: 0, forecast_date: '2027-03-10T00:00:00Z', forecast_buffer_days: -4, baseline_id: null,
  };

  it('says how the project stands, and keeps today\'s plan under a name', () => {
    const getSummary = vi.fn(() => of(SUMMARY));
    const captureBaseline = vi.fn((..._: unknown[]) => of({ label: 'Start', item_count: 5 }));
    setUp({ getSummary, captureBaseline } as never);
    const fixture = TestBed.createComponent(ProjectOverviewTabComponent);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const figures = [...root.querySelectorAll('.figure')].map(f => f.textContent?.replace(/\s+/g, ' ').trim());
    expect(figures[0]).toContain('40%');
    expect(figures[1]).toContain('projectOverview.targetAfter 4');
    expect(figures[2]).toContain('25%');
    expect(root.querySelector('[data-testid="project-baseline"]')?.textContent).toContain('projectOverview.noBaseline');

    fixture.componentInstance.ask();
    fixture.componentInstance.keep('  ', 'manual');
    expect(captureBaseline).not.toHaveBeenCalled();
    expect(fixture.componentInstance.refused()).toBe('projectOverview.nameNeeded');
    fixture.componentInstance.keep(' Start ', 'initial');
    expect(captureBaseline).toHaveBeenCalledWith('p1', { label: 'Start', trigger: 'initial' });
    expect(getSummary).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.asking()).toBe(false);
  });

  it('shows the work items as a tree that opens and closes', () => {
    setUp({ getWorkItemRollup: () => of({ items: PLAN }) } as never);
    const fixture = TestBed.createComponent(ProjectWorkPlanTabComponent);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const rows = () => [...root.querySelectorAll('[data-item]')].map(row => row.getAttribute('data-item'));
    expect(rows()).toEqual(['a', 'a1', 'a2', 'b', 'lost']);
    (root.querySelector('[data-item="a"] button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(rows()).toEqual(['a', 'b', 'lost']);
    expect(root.querySelector('[data-item="b"] a')?.getAttribute('href')).toBe('/xrm/entity/project_work_item/form?id=b');
  });

  it('says why the plan cannot be shown', () => {
    setUp({ getWorkItemRollup: () => throwError(() => ({ status: 403 })) } as never);
    const fixture = TestBed.createComponent(ProjectWorkPlanTabComponent);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('words for the error');
  });
});
