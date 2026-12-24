import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardService, WidgetExplanation } from '@attome/xrm/dashboard/data';
import { testChoice, testField } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { WidgetExplainPanelComponent } from './widget-explain-panel.component';

function render(part: object, answer: () => Observable<WidgetExplanation> = () => of({
  widget_id: 'w1', widget_type: 'bar_chart', data_class: 'structured', drillability: 'exact', definition_source: 'published', published_version_number: 2,
  definition_fingerprint: 'fp', definition_en: '', definition_ar: '', as_of: '2026-09-17T10:00:00Z', timezone: 'Asia/Bahrain', timezone_source: 'page', filters: [], ...part,
} as unknown as WidgetExplanation)) {
  const widgetExplain = vi.fn(answer);
  const fields = [testChoice('status', ['open', 'won']), testField('amount', 'currency'), testField('closed_on', 'date')];
  TestBed.configureTestingModule({
    imports: [WidgetExplainPanelComponent],
    providers: [
      ...pageProviders({}),
      { provide: DashboardService, useValue: { widgetExplain } },
      { provide: EntityService, useValue: { getSchema: () => of({ id: 'e1', name: 'Deal', plural_name: 'Deals', fields, relationships: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(WidgetExplainPanelComponent);
  for (const [name, value] of Object.entries({ dashboardId: 'd1', widgetId: 'w1', widgetName: 'Won deals', inputs: { parameters: { stage: 'won' } } })) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, host, widgetExplain, part: (selector: string) => host.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() };
}

const structured = {
  entity_logical_name: 'deal', measures: [{ aggregation: 'sum', field: 'amount', expression: 'SUM(amount)' }], group_field: 'closed_on', bucket: 'month',
  series_field: 'status', live_rows_only: true, access_level: 'team', caller_is_admin: false, presentation: {},
};

describe('WidgetExplainPanelComponent', () => {
  // regression: it said how a number came about in expressions and codes.
  it('says in words what is counted, of what, under which conditions and for whom', () => {
    const { host, widgetExplain, part } = render({ structured, filters: [{ field: 'status', op: 'eq', value: 'won', origin: { kind: 'parameter', name: 'stage' } }] });

    expect(widgetExplain).toHaveBeenCalledWith('d1', 'w1', { parameters: { stage: 'won' } });
    const told = part('[data-testid="definition"]');
    for (const words of ['dashboard.measure.sum amount', 'deal', 'closed_on (dashboard.explain.per.month)', 'dashboard.explain.access.team', 'dashboard.explain.liveRows']) expect(told).toContain(words);
    expect(part('[data-field="status"]')).toBe('status: Won(dashboard.explain.origin.parameter)');
    expect(told).not.toContain('SUM(');
    expect(host.querySelector('[data-metric]')).toBeNull();
  });

  it('keeps what only a builder asks for folded away', () => {
    const { host, part } = render({ structured, query: { query_name: 'Won deals', rows_are_the_result: true } });

    expect(host.querySelector<HTMLDetailsElement>('[data-technical]')?.open).toBe(false);
    const technical = part('[data-technical]');
    for (const words of ['SUM(amount)', 'Won deals', 'Asia/Bahrain', 'dashboard.explain.clock.page']) expect(technical).toContain(words);
  });

  // negative: a metric is counted once for everybody, and never claims to be the reader's own.
  it('says that a metric is the same for everybody, what it is now and what it is made of', () => {
    const current = { snapshot_id: 's1', period_start: '2026-09-01', actual: 42, status: 'at_risk', computed_at: '2026-09-17T09:00:00Z' };
    const child = { metric_id: 'm2', name: 'Won deals', unit: null, relation: 'formula_input', snapshot: { actual: 12 }, cycle: false, missing: false, truncated: false, children: [] };
    const { host, part } = render({ data_class: 'kpi', drillability: 'explain_only', kpi: { service_scoped: true, metrics: [{
      metric: { metric_id: 'm1', name: 'Win rate', unit: '%', period: 'month', status: 'ok', history: [], current }, source_kind: 'formula', formula: 'won / total', target: { target_value: 50 },
      lineage: { relation: 'root', cycle: false, missing: false, truncated: false, children: [child] },
    }] } });

    expect(host.textContent).toContain('dashboard.viewer.kpiServiceScoped');
    expect(host.querySelector('[data-testid="definition"]')).toBeNull();
    const told = part('[data-metric]');
    for (const words of ['Win rate', '42% (Sept 2026)', 'metricViews.status.at_risk', '50%', 'dashboard.explain.source.formula']) expect(told).toContain(words);
    expect(part('[data-testid="computed-at"]')).toContain('17 Sept 2026');
    expect(part('[data-metric] .parts li')).toContain('Won deals');
    expect(part('[data-technical]')).toContain('won / total');
  });

  it('says what went wrong, and tries again', () => {
    const answers: Observable<WidgetExplanation>[] = [throwError(() => ({ status: 503 })), of({ structured, filters: [], timezone: 'UTC', timezone_source: 'utc' } as unknown as WidgetExplanation)];
    const { fixture, host } = render({}, () => answers.shift()!);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('words for the error');

    host.querySelector<HTMLElement>('[role="alert"] button')!.click();
    fixture.detectChanges();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="definition"]')).not.toBeNull();
  });
});
