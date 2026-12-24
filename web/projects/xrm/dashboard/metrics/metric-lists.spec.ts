import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NEVER, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Metric, MetricService } from '@attome/xrm/dashboard/data';
import { pageProviders } from '../../testing/page-providers';
import { MetricCatalogueComponent } from './metric-catalogue.component';
import { ScorecardsComponent } from './scorecards.component';

const scorecards = [
  { id: 's2', data: { name: 'Service', description: 'Tickets and answers.' }, updated_at: '2026-09-01T00:00:00Z' },
  { id: 's1', data: { name: 'Sales', owner_user: 'u1' }, updated_at: '2026-09-01T00:00:00Z' },
];
const metric = (part: Partial<Metric>): Metric => ({
  id: 'm1', name: 'Win rate', key: 'win_rate', source_kind: 'formula', period: 'month', direction: 'higher_is_better', lineage_entities: [], certified: false, used_in: 3, ...part,
}) as unknown as Metric;

function render(page: Type<ScorecardsComponent | MetricCatalogueComponent>, metrics: Metric[] = []) {
  TestBed.configureTestingModule({
    imports: [page],
    providers: [
      ...pageProviders({}), { provide: MetricService, useValue: { all: () => of(metrics), values: () => NEVER } },
      { provide: AccessService, useValue: { ready: () => NEVER, hasPrivilege: () => false } },
      { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: ['create'], fields: [] }), get: () => NEVER, list: () => of({ data: scorecards, meta: {} }) } },
    ],
  });
  const fixture = TestBed.createComponent(page);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, host, rows: () => [...host.querySelectorAll('tbody tr')].map(row => row.textContent ?? '') };
}

describe('the scorecards', () => {
  // regression: "Scorecards" in the menu opened the list of metrics.
  it('are listed by name, and each opens', async () => {
    const { host, rows } = render(ScorecardsComponent);

    expect(rows().map(row => row.slice(0, 5))).toEqual(['Sales', 'Servi']);
    expect(host.querySelector('tbody a')?.getAttribute('href')).toBe('/xrm/metric/scorecards/view?id=s1');
    expect(host.querySelector('[data-testid="new-scorecard"]')).not.toBeNull();
  });
});

describe('the metrics', () => {
  it('say how they come about in words, and who answers for them by name', async () => {
    const { rows, fixture } = render(MetricCatalogueComponent, [metric({ certified: true, steward_ref: 'u1' }), metric({ id: 'm2', key: 'churn', name: 'Churn', source_kind: 'manual' })]);
    await fixture.whenStable();
    fixture.detectChanges();

    const [churn, winRate] = rows();
    for (const words of ['Win rate', 'dashboard.explain.source.formula', 'metricViews.every.month', 'metricViews.catalogue.certified', 'name of u1']) expect(winRate).toContain(words);
    expect(churn).toContain('dashboard.explain.source.manual');
    expect(churn).not.toContain('metricViews.catalogue.certified');
  });

  it('open beside the list', () => {
    const { host, fixture } = render(MetricCatalogueComponent, [metric({})]);
    host.querySelector<HTMLElement>('[data-metric="win_rate"]')!.click();
    fixture.detectChanges();

    expect(host.querySelector('xrm-metric-values')).not.toBeNull();
  });
});
