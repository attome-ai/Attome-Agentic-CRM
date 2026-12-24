import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { MetricService, MetricValue } from '@attome/xrm/dashboard/data';
import { pageProviders } from '../../testing/page-providers';
import { MetricValuesComponent, currentValues } from './metric-values.component';

const value = (id: string, period_start: string, actual: number | null, part: Partial<MetricValue> = {}): MetricValue =>
  ({ id, period_start, actual, status: 'on_track', computed_at: '2026-10-01T08:00:00Z', ...part }) as MetricValue;
const september = value('v3', '2026-09-01T00:00:00Z', 42, { superseded_ref: 'v2' });
const values = [september, value('v2', '2026-09-01T00:00:00Z', 40), value('v1', '2026-08-01T00:00:00Z', 38)];

interface Setup {
  definition?: object; targets?: [string, number][]; allowed?: string[]; rights?: string[];
  compute?: () => Observable<object>; computeTree?: () => Observable<object>; get?: () => Observable<object>;
}

function render({ definition = {}, targets = [], allowed = ['update'], rights = ['attome_metric.enter_value'], ...answers }: Setup = {}) {
  const compute = vi.fn((_id: string, _body: object) => (answers.compute ?? (() => of({ skipped: false, snapshot: september })))());
  const computeTree = vi.fn((_id: string) => (answers.computeTree ?? (() => of({ metrics: [{ metric_id: 'm1', outcome: 'computed' }] })))());
  const metric = { name: 'Win rate', source_kind: 'query', period: 'month', unit: '%', direction: 'higher_is_better', ...definition };
  const asked = vi.fn((_id: string, page: number) => of({ items: values, total: 30, page, page_size: 24 }));
  TestBed.configureTestingModule({
    imports: [MetricValuesComponent],
    providers: [
      ...pageProviders({}),
      { provide: MetricService, useValue: { values: asked, compute, computeTree } },
      { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => rights.includes(key) } },
      { provide: EntityService, useValue: {
        get: answers.get ?? (() => of({ id: 'm1', data: metric })), getSchema: () => of({ allowed_actions: allowed }),
        list: () => of({ data: targets.map(([period_start, target_value]) => ({ data: { period_start, target_value } })), meta: {} }),
      } },
    ],
  });
  const fixture = TestBed.createComponent(MetricValuesComponent);
  fixture.componentRef.setInput('metricId', 'm1');
  const changed = vi.fn();
  fixture.componentInstance.changed.subscribe(changed);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const by = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const text = (id: string) => by(id)?.textContent?.replace(/[\s\u00a0]+/g, ' ').trim();
  return { fixture, host, asked, compute, computeTree, changed, by, text, press: (id: string) => { by(id)!.click(); fixture.detectChanges(); } };
}

describe('MetricValuesComponent', () => {
  it('draws one value per period, the corrected one, oldest first', () => {
    expect(currentValues(values).map(one => one.id)).toEqual(['v1', 'v3']);
  });

  it('shows the newest value, what was aimed at and how it is doing', () => {
    const { host, text } = render({ targets: [['2026-09-01T00:00:00Z', 50]] });

    expect(text('latest')).toBe('Sept 202642%metricViews.status.on_track');
    expect(text('latest-target')).toBe('metricViews.scorecard.target50%');
    expect(host.querySelectorAll('.xch-legend li')).toHaveLength(2);
    // The one that was corrected is still there, and says so.
    const rows = [...host.querySelectorAll('[data-testid="metric-value-list"] tbody tr')].map(row => row.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain('metricViews.values.replaced');
    expect(rows[0]).not.toContain('metricViews.values.replaced');
  });

  // regression: a value nobody had set a target for was called "On track".
  it('says how a value is doing only against a target, or when there is none', () => {
    const { text, host } = render();
    expect(text('latest')).toBe('Sept 202642%');
    expect(host.textContent).not.toMatch(/metricViews\.status/i);
  });

  it('turns the list by asking for the next page, and keeps the newest value on top', () => {
    const { host, asked, fixture, text } = render();
    host.querySelector<HTMLElement>('base-pager button:last-of-type')!.click();
    fixture.detectChanges();

    expect(asked).toHaveBeenLastCalledWith('m1', 2, 24);
    expect(text('latest')).toContain('42%');
  });

  // regression: a metric could not get a value from the screen at all.
  it('has the present period worked out, and says when it has a value already', () => {
    const answers = [of({ skipped: true, snapshot: september }), of({ skipped: false, snapshot: september })];
    const { press, text, compute, changed, by } = render({ compute: () => answers.shift()! });
    press('work-out');
    expect(text('outcome')).toContain('metricViews.values.kept');
    expect(changed).not.toHaveBeenCalled();

    press('work-out-again');
    expect(compute.mock.calls.map(([, body]) => body)).toEqual([{ force: false }, { force: true }]);
    expect(by('outcome')?.dataset['tone']).toBe('good');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('works out what a formula is made of first, and says what stopped it', () => {
    const { press, computeTree, compute, text, by } = render({
      definition: { source_kind: 'formula' }, computeTree: () => of({ metrics: [{ metric_id: 'm1', outcome: 'failed', error: 'Won deals has no value.' }] }),
    });
    press('work-out');

    expect(computeTree).toHaveBeenCalledWith('m1');
    expect(compute).not.toHaveBeenCalled();
    expect(text('outcome')).toBe('metricViews.values.failed Won deals has no value.');
    expect(by('outcome')?.dataset['tone']).toBe('danger');
  });

  it('takes the value of a metric nothing works out, for any day of its period', () => {
    const { host, fixture, by, compute } = render({ definition: { source_kind: 'manual' } });
    expect(by('work-out')).toBeNull();
    (by('value-entered') as HTMLInputElement).valueAsNumber = 44.5;
    host.querySelector<HTMLInputElement>('input[type="date"]')!.value = '2026-08-15';
    host.querySelector('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();

    expect(compute).toHaveBeenCalledWith('m1', { actual: 44.5, period_start: '2026-08-15', force: true });
  });

  // negative: whoever may only read metrics is offered nothing the server would refuse.
  it('offers no value to those who may not give one', () => {
    expect(render({ allowed: ['read'] }).by('work-out')).toBeNull();
    TestBed.resetTestingModule();
    expect(render({ definition: { source_kind: 'manual' }, rights: [] }).by('value-entered')).toBeNull();
  });

  it('says what went wrong, and tries again', () => {
    const answers = [throwError(() => ({ status: 503 })), of({ id: 'm1', data: { name: 'Win rate' } })];
    const { host, fixture } = render({ get: () => answers.shift()! });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('words for the error');

    host.querySelector<HTMLElement>('[role="alert"] button')!.click();
    fixture.detectChanges();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
