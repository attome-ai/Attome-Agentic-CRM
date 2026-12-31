import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe, addDays, localDay } from '@attome/base';
import { MenuComponent, MessageComponent, ModalComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { listRecord } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { ListCellComponent, ListExport, isTechnical, listColumns } from '@attome/xrm/core/entity/list';
import { BucketKey, DashboardService, WidgetInputs, WidgetRecordsResponse } from '@attome/xrm/dashboard/data';
import { daysText } from '../dashboard-viewer/filter-values';
import type { DrillLevel } from '../dashboard-widget-view/widget-config';
import { AppliedFiltersComponent } from '../words/applied-filters.component';
import { DashboardWords } from '../words/dashboard-words';
import { TypeWords } from '../words/type-words';
import type { DatePeriod } from './periods';
import { WidgetCompareComponent } from './widget-compare.component';
import { WidgetLevelsComponent } from './widget-levels.component';

type Tab = 'records' | 'levels' | 'compare';
type Target = NonNullable<WidgetRecordsResponse['drill_through']>;

/** A clicked stretch of time, which the server hands over as its first and last day. */
function isStretch(value: unknown): value is { start: string; end: string } {
  return typeof value === 'object' && value !== null && 'start' in value && 'end' in value;
}

/** Where a click leads: another dashboard or a page, with the clicked values for its filters. Pure. */
export function targetAddress({ target_kind, target_dashboard_id, target_page_id, route, parameters }: Target): string | null {
  const params = new URLSearchParams();
  if (target_kind === 'dashboard') {
    if (!target_dashboard_id) return null;
    params.set('id', target_dashboard_id);
    if (target_page_id) params.set('page', target_page_id);
  }
  for (const [name, value] of Object.entries(parameters as Record<string, unknown>)) {
    if (value !== null && value !== undefined) params.set(name, isStretch(value) ? daysText({ from: value.start, to: value.end }) : String(value));
  }
  const path = target_kind === 'dashboard' ? '/xrm/dashboard/view' : route;
  if (!path) return null;
  return params.size ? `${path}${path.includes('?') ? '&' : '?'}${params}` : path;
}

/**
 * The records behind one value of a widget. The server finds them with the
 * same definition, filters, clock and rights the number was counted with, so
 * their count is the number; where it is not, the panel says why. The same
 * panel takes the value apart level by level and sets two periods beside
 * each other. "Other" is no condition a file could be asked for, so it has none.
 */
@Component({
  selector:   'xrm-widget-records-drawer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AppliedFiltersComponent, ListCellComponent, MenuComponent, MessageComponent, ModalComponent, TranslatePipe, WidgetCompareComponent, WidgetLevelsComponent,
  ],
  providers: [ListExport],
  templateUrl: './widget-records-drawer.component.html',
  styles: `
    .panel { display: grid; gap: .75rem; }
    p { margin: 0; }
    .more { justify-self: center; }
    td > .badge { margin-inline-start: .5rem; }
  `,
})
export class WidgetRecordsDrawerComponent implements OnInit {
  private readonly api    = inject(DashboardService);
  private readonly router = inject(Router);
  private readonly lang   = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words  = inject(DashboardWords);
  protected readonly files = inject(ListExport);

  readonly dashboardId = input.required<string>();
  readonly widgetId    = input.required<string>();
  readonly widgetName  = input('');
  readonly bucketLabel = input('');
  readonly bucketKey   = input<BucketKey | null>(null);
  readonly seriesKey   = input<BucketKey | null>(null);
  /** The filters and choices the number was counted with. */
  readonly inputs      = input<WidgetInputs>({});
  /** The fields its groups are taken apart by; the first is what the chart is grouped by. */
  readonly levels      = input<readonly DrillLevel[]>([]);
  /** Its groups are stretches of time, so two of them compare. */
  readonly canCompare  = input(false);
  /** Other widgets follow a choice made here. */
  readonly canCrossFilter = input(false);
  readonly measure     = input('');
  readonly currency    = input<string | null>(null);

  readonly closed      = output<void>();
  readonly crossFilter = output<void>();

  protected readonly busy = signal(false);
  protected readonly fault = signal('');
  readonly answer = signal<WidgetRecordsResponse | null>(null);
  readonly records = signal<readonly EntityRecord[]>([]);
  readonly tab = signal<Tab>('records');

  protected readonly type = new TypeWords(() => this.answer()?.records.entity_logical_name);
  protected readonly entity = computed(() => this.answer()?.records.entity_logical_name ?? '');
  protected readonly heading = computed(() =>
    [this.widgetName(), this.bucketLabel()].filter(Boolean).join(' · ') || this.lang.translate('dashboard.records.title'));
  protected readonly total = computed(() => {
    const total = this.answer()?.records.total;
    return total === undefined ? '' : this.lang.translate('dashboard.records.total', { count: total, n: this.format.number(total) });
  });
  protected readonly tabs = computed<readonly Tab[]>(() => [
    'records', ...(this.levels().length > 1 && this.bucketKey() ? ['levels' as const] : []), ...(this.canCompare() ? ['compare' as const] : []),
  ]);

  protected readonly columns = computed(() => {
    const schema = this.type.schema() ?? null;
    const returned = this.answer()?.records.columns ?? [];
    const names = new Set(returned.map(column => column.name));
    return listColumns(returned
      // An amount's currency stands with the amount.
      .filter(({ name }) => !isTechnical(name) && !(name.endsWith('_currency') && names.has(name.slice(0, -'_currency'.length))))
      .map(({ name, data_type }) => ({
        name, display_name: name, data_type: schema ? '' : data_type, is_visible: true, is_sortable: false, is_searchable: false, is_clickable: false, route_template: '',
      })), schema, this.lang);
  });
  protected readonly canExport = computed(() =>
    !!this.answer()?.records.drill_filters && actionAllowed(this.type.schema()?.allowed_actions, 'export'));
  /** The records an agent changed last. */
  protected readonly byAgent = computed(() =>
    new Set((this.answer()?.trails ?? []).filter(trail => trail.agent_run_id).map(trail => trail.record_id)));

  /** Why the records do not add up to the number. */
  protected readonly parity = computed(() => {
    const parity = this.answer()?.parity;
    if (!parity || parity.matches || parity.reason === 'not_comparable') return '';
    return this.lang.translate(`dashboard.records.parity.${parity.reason}`, {
      value: this.words.amount(parity.value), total: this.format.number(parity.listed_total),
    });
  });
  /** How they compare with the value a metric recorded. */
  protected readonly recorded = computed(() => {
    const parity = this.answer()?.metric_parity;
    if (!parity) return '';
    const { snapshot_value: value, listed_total: total } = parity;
    if (value === null || value === undefined) return this.lang.translate('dashboard.records.noSnapshot');
    const how = !parity.counts_records ? 'snapshotValue' : value === total ? 'snapshotMatches' : 'snapshotDiffers';
    return this.lang.translate(`dashboard.records.${how}`, { value: this.format.number(value), total: this.format.number(total) });
  });
  protected readonly target = computed(() => {
    const target = this.answer()?.drill_through;
    return target ? targetAddress(target) : null;
  });

  /** The days of the group that was clicked. */
  protected readonly days = computed<DatePeriod | null>(() => {
    const key = this.bucketKey();
    if (key?.kind !== 'range') return null;
    const zone = this.answer()?.timezone;
    return { from: localDay(new Date(key.start), zone), to: addDays(localDay(new Date(key.end), zone), -1) };
  });

  ngOnInit(): void { this.load(); }

  loadMore(): void {
    const cursor = this.answer()?.records.next_cursor;
    if (cursor) this.load(cursor);
  }

  protected load(after?: string): void {
    this.busy.set(true);
    this.fault.set('');
    this.api.widgetRecords(this.dashboardId(), this.widgetId(), {
      ...this.inputs(), bucket_key: this.bucketKey() ?? undefined, series_key: this.seriesKey() ?? undefined, after_id: after, page_size: 50,
    }).subscribe({
      next: answer => {
        this.busy.set(false);
        this.answer.set(answer);
        const page = (answer.records.rows as Record<string, unknown>[]).map(listRecord);
        this.records.update(before => (after ? [...before, ...page] : page));
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.fault.set(this.lang.errorText(e));
      },
    });
  }

  protected save(format: 'xlsx' | 'csv'): void {
    const records = this.answer()?.records;
    if (records?.drill_filters) void this.files.save(records.entity_logical_name, format, records.drill_filters as Parameters<ListExport['save']>[2], records.total);
  }

  protected follow(address: string): void { void this.router.navigateByUrl(address); }
}
