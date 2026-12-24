import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardService, WidgetRecordsResponse } from '@attome/xrm/dashboard/data';
import { testChoice, testField } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { WidgetRecordsDrawerComponent, targetAddress } from './widget-records-drawer.component';

const WON = [{ field: 'status', op: 'eq', value: 'won' }];

function found(rows: Record<string, unknown>[], part: Partial<WidgetRecordsResponse> = {}, records: Partial<WidgetRecordsResponse['records']> = {}): WidgetRecordsResponse {
  return {
    widget_id: 'w1', drillability: 'exact', definition_source: 'published', definition_fingerprint: 'fp', timezone: 'UTC', timezone_source: 'utc',
    applied_filters: [{ filter: WON[0], origin: { kind: 'parameter', name: 'stage' } }],
    some_records_hidden: false, trails: [], parity: { matches: true, reason: 'equal', value: 3, listed_total: 3 },
    records: {
      entity_logical_name: 'deal', rows, total: 3, as_of: '2026-09-17T10:00:00Z', next_cursor: null, drill_filters: WON,
      columns: ['id', 'name', 'amount', 'amount_currency', 'owner_ref'].map(name => ({ name, data_type: 'text' })), ...records,
    },
    ...part,
  } as unknown as WidgetRecordsResponse;
}

function open(answers: WidgetRecordsResponse[], inputs: Record<string, unknown> = {}, allowed = ['read', 'export']) {
  const widgetRecords = vi.fn((_dashboard: string, _widget: string, _asked: Record<string, unknown>) => of(answers.shift()!));
  const exportRecords = vi.fn(() => NEVER);
  const schema = {
    id: 'e1', name: 'Deal', plural_name: 'Deals', relationships: [], allowed_actions: allowed,
    fields: [testField('name'), testChoice('status', ['won', 'lost']), testField('amount', 'currency')],
  };
  TestBed.configureTestingModule({
    imports: [WidgetRecordsDrawerComponent],
    providers: [
      ...pageProviders({}),
      { provide: DashboardService, useValue: { widgetRecords, drillDown: () => NEVER, compare: () => NEVER } },
      { provide: EntityService, useValue: { getSchema: () => of(schema), exportRecords } },
    ],
  });
  const fixture = TestBed.createComponent(WidgetRecordsDrawerComponent);
  const given = {
    dashboardId: 'd1', widgetId: 'w1', widgetName: 'Deals by status', bucketLabel: 'Won', bucketKey: { kind: 'value', value: 'won' },
    inputs: { parameters: { stage: 'won' } }, ...inputs,
  };
  for (const [name, value] of Object.entries(given)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, host, widgetRecords, exportRecords, mark: (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
}

const trail = (record_id: string, agent_run_id: string | null) => ({ record_id, agent_run_id, timeline_url: '' });
const row = (id: string, part: Record<string, unknown> = {}) => ({ id, name: `Deal ${id}`, amount: 5000, amount_currency: 'SAR', owner_ref: 'u1', ...part });

describe('WidgetRecordsDrawerComponent', () => {
  it('asks for one group with the filters its number was counted with', () => {
    const { widgetRecords, mark } = open([found([row('r1')])]);

    expect(widgetRecords).toHaveBeenCalledWith('d1', 'w1', expect.objectContaining({
      bucket_key: { kind: 'value', value: 'won' }, parameters: { stage: 'won' }, page_size: 50,
    }));
    expect(mark('widget-records')?.textContent).toContain('Deals by status · Won');
    expect(mark('widget-records')?.textContent).toContain('dashboard.records.total 3');
  });

  it('writes conditions, headings and values in words, and shows no ids', () => {
    const { host } = open([found([row('r1')])]);

    expect(host.querySelector('[data-field="status"]')?.textContent).toContain('status: Won');
    expect(host.querySelector('[data-field="status"]')?.textContent).toContain('dashboard.explain.origin.parameter');
    expect([...host.querySelectorAll('th')].map(th => th.textContent?.trim())).toEqual(['name', 'amount', 'recordList.columns.owner_ref']);
    const cells = [...host.querySelectorAll('tbody td')].map(td => td.textContent?.trim().replace(/\u00a0/g, ' '));
    expect(cells[1]).toBe('SAR 5,000');
    expect(cells[0]).toBe('Deal r1');
    expect(host.querySelector('tbody a')?.getAttribute('href')).toContain('id=r1');
  });

  it('adds further records below the present ones', () => {
    const { fixture, widgetRecords, mark } = open([found([row('r1')], {}, { next_cursor: 'after-r1' }), found([row('r2')])]);

    mark('more-records')!.click();
    fixture.detectChanges();
    expect(widgetRecords.mock.lastCall![2]).toEqual(expect.objectContaining({ after_id: 'after-r1' }));
    expect(fixture.componentInstance.records().map(record => record.id)).toEqual(['r1', 'r2']);
    expect(mark('more-records')).toBeNull();
  });

  // regression: the file was asked for, and never given.
  it('saves exactly these records as a file, with the headings in words', () => {
    const { host, exportRecords } = open([found([row('r1')])]);
    host.querySelector<HTMLElement>('[data-export="csv"]')!.click();

    expect(exportRecords).toHaveBeenCalledWith('deal', 'csv', [], WON, { labels: true });
  });

  it('offers no file for "Other", which no condition can name', () => {
    expect(open([found([row('r1')], {}, { drill_filters: null })]).mark('save-records')).toBeNull();
  });

  // negative: the right to export is a right of its own.
  it('offers no file to who may not save one', () => {
    expect(open([found([row('r1')])], {}, ['read']).mark('save-records')).toBeNull();
  });

  it('says why the records do not add up to the number', () => {
    const { mark } = open([found([row('r1')], { parity: { matches: false, reason: 'data_changed_since_computed', value: 4, listed_total: 3 } })]);

    expect(mark('parity')?.textContent).toContain('dashboard.records.parity.data_changed_since_computed 4 3');
  });

  it('says nothing when they do, or when nobody can tell', () => {
    expect(open([found([row('r1')])]).mark('parity')).toBeNull();
    TestBed.resetTestingModule();
    expect(open([found([row('r1')], { parity: { matches: false, reason: 'not_comparable', value: 4, listed_total: 3 } })]).mark('parity')).toBeNull();
  });

  it('sets the records beside the value a metric recorded', () => {
    const metric = { metric_id: 'm1', period_start: '2026-09-01', listed_total: 3, counts_records: true, as_of_available: false };
    const said = (part: object) => {
      TestBed.resetTestingModule();
      return open([found([row('r1')], { metric_parity: { ...metric, ...part } })]).host.querySelector('[data-parity]')?.textContent;
    };
    expect(said({ snapshot_value: 3 })).toContain('dashboard.records.snapshotMatches 3 3');
    expect(said({ snapshot_value: 4 })).toContain('dashboard.records.snapshotDiffers 4 3');
    expect(said({ snapshot_value: 4, counts_records: false })).toContain('dashboard.records.snapshotValue 4 3');
    expect(said({ snapshot_value: null })).toContain('dashboard.records.noSnapshot');
  });

  it('says when the number counts records this person may not open, and never how many', () => {
    expect(open([found([row('r1')], { some_records_hidden: true })]).host.querySelector('[data-hidden]')?.textContent).toBe('dashboard.records.someHidden');
    TestBed.resetTestingModule();
    expect(open([found([row('r1')])]).host.querySelector('[data-hidden]')).toBeNull();
  });

  it('marks what an agent changed last', () => {
    const { host } = open([found([row('r1'), row('r2')], { trails: [trail('r2', 'a1'), trail('r1', null)] })]);

    const marked = [...host.querySelectorAll('tbody tr')].map(line => !!line.querySelector('[data-testid="agent-changed"]'));
    expect(marked).toEqual([false, true]);
  });

  it('narrows the dashboard by this group, when other widgets follow it', () => {
    const { fixture, mark } = open([found([row('r1')])], { canCrossFilter: true });
    const asked = vi.fn();
    fixture.componentInstance.crossFilter.subscribe(asked);
    mark('filter-dashboard')!.click();

    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('leads on to where the widget points', () => {
    const { mark } = open([found([row('r1')], {
      drill_through: { target_kind: 'dashboard', target_dashboard_id: 'd2', target_page_id: 'p7', route: null, parameters: { stage: 'won' } } as unknown as WidgetRecordsResponse['drill_through'],
    })]);
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    mark('drill-through')!.click();

    expect(go).toHaveBeenCalledWith('/xrm/dashboard/view?id=d2&page=p7&stage=won');
  });

  it('has a tab for the levels below a group and one for two periods, where there are any', () => {
    const tabs = (inputs: Record<string, unknown>) => {
      TestBed.resetTestingModule();
      return [...open([found([row('r1')])], inputs).host.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-testid'));
    };
    const levels = [{ attribute: 'status' }, { attribute: 'owner_ref' }];
    expect(tabs({})).toEqual([]);
    expect(tabs({ levels })).toEqual(['records-tab', 'levels-tab']);
    expect(tabs({ levels: levels.slice(0, 1) })).toEqual([]);
    expect(tabs({ levels, bucketKey: null })).toEqual([]);
    expect(tabs({ canCompare: true })).toEqual(['records-tab', 'compare-tab']);
  });

  it('says what went wrong, and tries again', () => {
    const { fixture, host, widgetRecords } = open([found([row('r1')], {}, { next_cursor: 'after-r1' }), found([row('r1')])]);
    widgetRecords.mockReturnValueOnce(throwError(() => ({ status: 503 })) as never);
    fixture.componentInstance.loadMore();
    fixture.detectChanges();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('words for the error');

    host.querySelector<HTMLElement>('[role="alert"] button')!.click();
    fixture.detectChanges();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.componentInstance.records()).toHaveLength(1);
  });
});

describe('where a click leads', () => {
  const target = (part: object) => targetAddress({ target_kind: 'dashboard', target_dashboard_id: 'd2', parameters: {}, ...part } as Parameters<typeof targetAddress>[0]);

  // regression: a month was handed over as an instant, which no filter for days takes.
  it('hands a stretch of time over as its days, and leaves out what has no value', () => {
    expect(target({ parameters: { period: { start: '2026-09-01', end: '2026-09-30' }, stage: null, region: 'North & East' } }))
      .toBe('/xrm/dashboard/view?id=d2&period=2026-09-01..2026-09-30&region=North+%26+East');
  });

  it('adds to the address of a page what it already asks for', () => {
    expect(target({ target_kind: 'route', route: '/xrm/entity/deal/list?view=v1', parameters: { q: 'won' } })).toBe('/xrm/entity/deal/list?view=v1&q=won');
    expect(target({ target_kind: 'route', route: '/xrm/my-work' })).toBe('/xrm/my-work');
  });

  it('is nowhere when the widget names no place', () => {
    expect(target({ target_dashboard_id: null })).toBeNull();
    expect(target({ target_kind: 'route', route: null })).toBeNull();
  });
});
