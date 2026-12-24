import { TestBed } from '@angular/core/testing';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ChooseRecordsComponent } from '@attome/xrm/core/entity/pickers';
import { MetricService, ScorecardItem } from '@attome/xrm/dashboard/data';
import { By } from '@angular/platform-browser';
import { pageProviders } from '../../testing/page-providers';
import { ScorecardComponent, freshness, standing } from './scorecard.component';

const item = (id: string, name: string, part: object = {}): ScorecardItem => ({
  metric_id: id, key: id, name, unit: 'SAR', period: 'month', period_start: '2026-09-01T00:00:00Z', actual: 42_000, target: 50_000, status: 'at_risk', sort_order: 1,
  freshness: { is_stale: false, failed: false, computed_at: '2026-10-01T08:00:00Z' }, ...part,
}) as unknown as ScorecardItem;

interface Setup { items?: ScorecardItem[]; allowed?: string[]; rights?: string[]; scorecard?: () => Observable<object> }

function render({ items = [], allowed = ['create', 'update'], rights = ['attome_metric.set_target'], ...answers }: Setup = {}) {
  const create = vi.fn((_entity: string, _line: object) => of({ id: 'l1' }));
  const scorecard = vi.fn((_id: string) => (answers.scorecard ?? (() => of({ id: 's1', name: 'Sales', description: 'What the team is held to.', items })))());
  TestBed.configureTestingModule({
    imports: [ScorecardComponent],
    providers: [
      ...pageProviders({}),
      { provide: MetricService, useValue: { scorecard, values: () => NEVER,
        comments: (id: string) => (id === 'm2' ? throwError(() => ({ status: 403 })) : of({ items: [{ body: `about ${id}` }, { body: 'older' }] })) } },
      { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => rights.includes(key) } },
      { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: allowed, fields: [] }), create, get: () => NEVER, list: () => NEVER, lookupSearch: () => NEVER } },
    ],
  });
  const fixture = TestBed.createComponent(ScorecardComponent);
  fixture.componentRef.setInput('id', 's1');
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return {
    fixture, host, create, scorecard, by: (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    rows: () => [...host.querySelectorAll('[data-testid="scorecard"] tbody tr')].map(row => row.textContent?.replace(/[\s\u00a0]+/g, ' ') ?? ''),
  };
}

describe('how a metric on a scorecard is doing', () => {
  // regression: a metric without a target was called "On track".
  it('is said against a target, or when there is no value', () => {
    expect(standing({ status: 'on_track', target: 50 })).toBe('on_track');
    expect(standing({ status: 'on_track', target: 0 })).toBe('on_track');
    expect(standing({ status: 'on_track', target: null })).toBe('');
    expect(standing({ status: 'no_data', target: null })).toBe('no_data');
    expect(standing({ status: null, target: 50 })).toBe('');
  });

  it('is marked when the value could be newer', () => {
    const told = (failed: boolean, is_stale: boolean) => freshness(item('m1', 'Revenue', { freshness: { failed, is_stale } }));
    expect([told(false, false), told(false, true), told(true, true)]).toEqual([null, 'stale', 'failed']);
  });
});

describe('ScorecardComponent', () => {
  it('shows each metric with its value, target, state and what was last written about it', () => {
    const { rows, host, by } = render({ items: [item('m1', 'Revenue'), item('m2', 'Churn', { unit: '%', actual: 3, target: null, freshness: { failed: true, is_stale: true, computed_at: null } })] });

    const [churn, revenue] = [rows().find(row => row.includes('Churn')), rows().find(row => row.includes('Revenue'))];
    for (const words of ['SAR 42,000', 'Sept 2026', 'SAR 50,000', 'metricViews.status.at_risk', 'about m1']) expect(revenue).toContain(words);
    expect(revenue).not.toContain('older');
    expect(churn).toContain('3%');
    expect(churn).not.toContain('metricViews.status');
    expect(by('badge-failed')).not.toBeNull();
    expect(host.querySelector('h1')?.textContent).toContain('Sales');
  });

  it('opens the past values of a metric beside the list', () => {
    const { fixture, host } = render({ items: [item('m1', 'Revenue')] });
    host.querySelector<HTMLElement>('[data-metric="m1"]')!.click();
    fixture.detectChanges();

    expect(host.querySelector('xrm-metric-values')).not.toBeNull();
  });

  it('divides the target of a metric that has a period', () => {
    const { fixture, host, by } = render({ items: [item('m1', 'Revenue')] });
    by('spread')!.click();
    fixture.detectChanges();
    expect(host.querySelector('xrm-target-spread-dialog')).not.toBeNull();

    TestBed.resetTestingModule();
    expect(render({ items: [item('m1', 'Revenue', { period_start: null })] }).by('spread')).toBeNull();
  });

  it('puts metrics after the ones that are there, and reads itself again', async () => {
    const { fixture, by, create, scorecard } = render({ items: [item('m1', 'Revenue', { sort_order: 4 })] });
    by('add-metrics')!.click();
    fixture.detectChanges();
    const choose = fixture.debugElement.query(By.directive(ChooseRecordsComponent)).componentInstance as ChooseRecordsComponent;
    expect(choose.without()).toEqual(['m1']);
    choose.chosen.emit(['m2', 'm3']);
    await fixture.whenStable();

    expect(create.mock.calls.map(([entity, line]) => [entity, line])).toEqual([
      ['metric_scorecard_item', { scorecard_ref: 's1', metric_ref: 'm2', sort_order: 5 }], ['metric_scorecard_item', { scorecard_ref: 's1', metric_ref: 'm3', sort_order: 6 }],
    ]);
    expect(scorecard).toHaveBeenCalledTimes(2);
  });

  // negative: whoever may only read a scorecard is offered no change.
  it('offers nothing to those who may only read', () => {
    const { by } = render({ items: [item('m1', 'Revenue')], allowed: ['read'], rights: [] });

    expect([by('add-metrics'), by('edit-scorecard'), by('spread')]).toEqual([null, null, null]);
  });

  it('says what went wrong, and tries again', () => {
    const answers = [throwError(() => ({ status: 404 })), of({ id: 's1', name: 'Sales', items: [] })];
    const { fixture, host } = render({ scorecard: () => answers.shift()! });
    expect(host.querySelector('base-message')?.textContent).toContain('words for the error');

    host.querySelector<HTMLElement>('base-message button')!.click();
    fixture.detectChanges();
    expect(host.textContent).toContain('metricViews.scorecard.empty');
  });
});
