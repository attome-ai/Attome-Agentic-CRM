import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, InjectionToken, Type, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { LangService, LocalFormat, ScreenService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityRouteRegistry, entityFormRoute } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import {
  ListQuery, ListToolbarComponent, ListToolsComponent, NewRecordComponent, RecordTableComponent,
} from '@attome/xrm/core/entity/list';
import {
  CalendarViewComponent, KanbanBoardComponent, MapViewComponent, SplitViewComponent, TimelineViewComponent,
} from '@attome/xrm/core/entity/views';
import type { ViewKind } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

export type ChartViewLoader = () => Promise<Type<unknown>>;
export const loadChartView: ChartViewLoader = () => import('@attome/xrm/dashboard/chart').then(m => m.ChartViewComponent);
/** Fetches what draws a chart, the first time one is shown; replaced in specs. */
export const CHART_VIEW_LOADER = new InjectionToken<ChartViewLoader>('CHART_VIEW_LOADER', {
  providedIn: 'root',
  factory: () => loadChartView,
});

/** The ways whose records are all of the list's; a calendar only reads those of its month. */
const COUNTED: ReadonlySet<ViewKind> = new Set<ViewKind>(['list', 'kanban', 'map']);

/**
 * The page of a record type: its name, how many there are, "New", one row of
 * tools, and the records drawn the way the chosen view says. Which view, what
 * narrows it and which page is in the address (`ListQuery`), so a link sent to
 * a colleague shows the same.
 */
@Component({
  selector: 'attome-metadata-list-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CalendarViewComponent, KanbanBoardComponent, ListToolbarComponent, ListToolsComponent, MapViewComponent, MessageComponent, NewRecordComponent,
    NgComponentOutlet, PageHeaderComponent, RecordTableComponent, SplitViewComponent, TimelineViewComponent, TranslatePipe,
  ],
  providers: [ListQuery],
  templateUrl: './entity-list-page.component.html',
  styleUrl: './entity-list-page.component.css',
  host: { class: 'page-stack' },
})
export class EntityListPageComponent {
  private readonly router = inject(Router);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly chartLoader = inject(CHART_VIEW_LOADER);
  protected readonly query = inject(ListQuery);
  protected readonly phone = inject(ScreenService).phone;

  /** The record type. */
  readonly name = input('');

  /** Whether the rows are a spreadsheet. They stay a table as long as they are. */
  protected readonly editing = signal(false);
  protected readonly drawn = computed<ViewKind | 'split'>(() => {
    const kind = this.query.kind();
    if (this.editing()) return 'list';
    return kind === 'list' && this.query.asked().split && !this.phone() ? 'split' : kind;
  });

  protected readonly title = computed(() =>
    this.menu.listName(this.name()) ?? this.query.schema()?.plural_name ?? this.names.type(this.name())?.name ?? '');
  protected readonly lead = computed(() => {
    const total = this.query.total();
    if (total === null || !COUNTED.has(this.query.kind())) return '';
    return this.lang.translate(this.query.about() ? 'recordList.about' : 'recordList.count', { count: total, n: this.format.number(total) });
  });
  protected readonly adds = computed(() => actionAllowed(this.query.schema()?.allowed_actions, 'create'));
  protected readonly newLabel = computed(() => {
    const name = this.query.schema()?.name;
    return name ? this.lang.translate('xrmForm.newOf', { name }) : this.lang.translate('recordList.add');
  });

  readonly chart = signal<Type<unknown> | null>(null);
  readonly chartFailed = signal(false);

  constructor() {
    this.query.followAddress();
    effect(() => {
      const entity = this.name();
      untracked(() => {
        this.editing.set(false);
        this.query.open(entity);
      });
    });
    effect(() => {
      if (this.drawn() === 'chart' && !this.chart()) untracked(() => this.loadChart());
    });
  }

  protected loadChart(): void {
    this.chartFailed.set(false);
    this.chartLoader().then(chart => this.chart.set(chart), () => this.chartFailed.set(true));
  }

  /** Opens an empty form: of the chosen kind (A27-T4), and with these values, such as the state of a board's column. */
  onCreate(recordType: string | null = null, values: Readonly<Record<string, string>> = {}): void {
    const own = this.registry.get(this.name())?.newPage;
    const queryParams = { ...(recordType && { record_type: recordType }), ...values };
    void this.router.navigate(own ? [own] : entityFormRoute(this.name()), Object.keys(queryParams).length ? { queryParams } : undefined);
  }
}
