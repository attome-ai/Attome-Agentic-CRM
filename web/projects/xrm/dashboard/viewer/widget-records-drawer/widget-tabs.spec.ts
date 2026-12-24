import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardService, WidgetCompareResponse, WidgetDrillDownResponse } from '@attome/xrm/dashboard/data';
import { testChoice, testField } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { TypeWords } from '../words/type-words';
import { WidgetCompareComponent } from './widget-compare.component';
import { WidgetLevelsComponent } from './widget-levels.component';

@Component({
  selector: 'xrm-levels-host', standalone: true, imports: [WidgetLevelsComponent],
  template: `<xrm-widget-levels dashboardId="d1" widgetId="w1" [inputs]="{ parameters: { region: 'North' } }" [type]="type" [levels]="levels"
    [group]="{ kind: 'value', value: 'won' }" groupName="Won" measure="Sum of amount" currency="SAR" />`,
})
class LevelsHostComponent {
  readonly type = new TypeWords(() => 'deal');
  readonly levels = [{ attribute: 'status' }, { attribute: 'closed_on', grain: 'month' as const }, { attribute: 'priority' }];
}

@Component({
  selector: 'xrm-compare-host', standalone: true, imports: [WidgetCompareComponent],
  template: `<xrm-widget-compare dashboardId="d1" widgetId="w1" [inputs]="{}" entity="deal" [type]="type" [clicked]="clicked()" timeZone="UTC" [currency]="currency()" />`,
})
class CompareHostComponent {
  readonly type = new TypeWords(() => 'deal');
  readonly clicked = input<{ from: string; to: string } | null>(null);
  readonly currency = input<string | null>('SAR');
}

const schema = {
  id: 'e1', name: 'Deal', plural_name: 'Deals', relationships: [],
  fields: [testChoice('status', ['won', 'lost']), testChoice('priority', ['high', 'low']), testField('closed_on', 'date'), testField('amount', 'currency')],
};

function providers(api: object) {
  return [...pageProviders({}), { provide: DashboardService, useValue: api }, { provide: EntityService, useValue: { getSchema: () => of(schema) } }];
}

function level(attribute: string, buckets: WidgetDrillDownResponse['buckets'], breadcrumb: WidgetDrillDownResponse['breadcrumb'], grain?: string): WidgetDrillDownResponse {
  return { widget_id: 'w1', level_index: breadcrumb.length, attribute, grain, additive: true, buckets, breadcrumb, timezone: 'UTC' } as WidgetDrillDownResponse;
}

describe('a group taken apart', () => {
  const won = { attribute: 'status', key: { kind: 'value' as const, value: 'won' }, label: 'won' };
  const march = { kind: 'range' as const, start: '2026-03-01T00:00:00Z', end: '2026-04-01T00:00:00Z' };

  function open() {
    const answers = [
      level('closed_on', [{ key: march, label: '2026-03', value: 5000 }, { key: { kind: 'other' }, label: null, value: 100 }] as never, [won] as never, 'month'),
      level('priority', [{ key: { kind: 'value', value: 'high' }, label: 'high', value: 5000 }] as never,
        [won, { attribute: 'closed_on', key: march, label: '2026-03' }] as never),
      level('closed_on', [], [won] as never, 'month'),
    ];
    const drillDown = vi.fn((_dashboard: string, _widget: string, _asked: Record<string, unknown>) => of(answers.shift()!));
    TestBed.configureTestingModule({ imports: [LevelsHostComponent], providers: providers({ drillDown }) });
    const fixture = TestBed.createComponent(LevelsHostComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const cells = () => [...host.querySelectorAll('td')].map(td => td.textContent?.trim().replace(/\u00a0/g, ' '));
    return { fixture, host, drillDown, cells };
  }

  // regression: the clicked group was handed over as one of the next level.
  it('starts with the clicked group, and names the next one in words', () => {
    const { host, drillDown, cells } = open();

    expect(drillDown).toHaveBeenCalledWith('d1', 'w1', { parameters: { region: 'North' }, path: [{ kind: 'value', value: 'won' }] });
    expect(host.querySelector('th')?.textContent).toBe('closed_on');
    expect(cells()).toEqual(['Mar 2026', 'SAR 5,000', 'dashboard.viewer.chartOtherBucket', 'SAR 100']);
    expect(host.querySelectorAll('td button')).toHaveLength(1);
  });

  it('goes a level deeper, and back by its trail', () => {
    const { fixture, host, drillDown, cells } = open();
    host.querySelector<HTMLElement>('td button')!.click();
    fixture.detectChanges();
    expect(drillDown.mock.lastCall![2]['path']).toEqual([{ kind: 'value', value: 'won' }, march]);
    expect(cells()).toEqual(['High', 'SAR 5,000']);
    expect([...host.querySelector('nav')!.children].map(step => step.textContent?.trim()).filter(Boolean)).toEqual(['Won', 'Mar 2026']);
    // The last level has nothing below it.
    expect(host.querySelector('td button')).toBeNull();

    host.querySelector<HTMLElement>('nav button')!.click();
    fixture.detectChanges();
    expect(drillDown.mock.lastCall![2]['path']).toEqual([{ kind: 'value', value: 'won' }]);
    expect(cells()).toEqual(['dashboard.viewer.noRowsReturned']);
  });
});

describe('two periods side by side', () => {
  const answer: WidgetCompareResponse = {
    widget_id: 'w1', date_attribute: 'closed_on', measured_attribute: 'amount', in_a: 4, in_b: 5, entered: ['r1'], entered_total: 2, left: [], left_total: 0,
    changed: [{ record_id: 'r3', old_value: '1000', new_value: null, changed_at: '2026-03-02T00:00:00Z' }], next_cursor: 'after-r1',
  };

  function open(clicked: { from: string; to: string } | null) {
    const compare = vi.fn((_dashboard: string, _widget: string, _asked: Record<string, unknown>) => of(answer));
    TestBed.configureTestingModule({ imports: [CompareHostComponent], providers: providers({ compare }) });
    const fixture = TestBed.createComponent(CompareHostComponent);
    fixture.componentRef.setInput('clicked', clicked);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const run = () => { host.querySelector('form')!.dispatchEvent(new Event('submit')); fixture.detectChanges(); };
    return { fixture, host, compare, run };
  }

  it('starts with the clicked stretch and the one before it', () => {
    const { host, compare, run } = open({ from: '2026-03-01', to: '2026-03-31' });
    expect([...host.querySelectorAll('input')].map(field => field.value)).toEqual(['2026-02-01', '2026-02-28', '2026-03-01', '2026-03-31']);

    run();
    expect(compare.mock.lastCall![2]).toEqual(expect.objectContaining({
      period_a: { from: '2026-02-01T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' }, period_b: { from: '2026-03-01T00:00:00.000Z', to: '2026-04-01T00:00:00.000Z' },
    }));
  });

  it('names the records that came and went, and what changed', () => {
    const { fixture, host, run } = open({ from: '2026-03-01', to: '2026-03-31' });
    run();

    expect(host.querySelector('[data-testid="compare-entered"]')?.textContent).toContain('name of r1');
    expect(host.querySelector('[data-testid="compare-entered"] .count')?.textContent).toBe('2');
    const changed = () => host.querySelector('[data-testid="compare-changed"] li')!;
    expect(changed().textContent).toContain('name of r3');
    expect(changed().querySelector('.num')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('SAR 1,000 —');

    // regression: an amount of an unknown currency was shown in the deployment's own.
    fixture.componentRef.setInput('currency', null);
    fixture.detectChanges();
    expect(changed().querySelector('.num')?.textContent?.trim()).toMatch(/^1,000/);
  });

  it('adds further records to those that are shown', () => {
    const { fixture, host, compare, run } = open({ from: '2026-03-01', to: '2026-03-31' });
    run();
    compare.mockReturnValueOnce(of({ ...answer, entered: ['r2'], changed: [], next_cursor: null }));
    host.querySelector<HTMLElement>(':scope xrm-widget-compare > button')!.click();
    fixture.detectChanges();

    expect(compare.mock.lastCall![2]['after_id']).toBe('after-r1');
    expect(host.querySelectorAll('[data-testid="compare-entered"] li')).toHaveLength(2);
    expect(host.querySelector('[data-testid="compare-changed"]')).not.toBeNull();
  });

  it('asks for the days first', () => {
    const { host, compare, run } = open(null);
    run();

    expect(compare).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('dashboard.records.compare.invalid');
  });
});
