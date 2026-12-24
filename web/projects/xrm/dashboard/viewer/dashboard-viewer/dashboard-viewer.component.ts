import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Router, RouterLink } from '@angular/router';
import { Observable, Subject, Subscription, catchError, forkJoin, map, of, switchMap } from 'rxjs';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityRecordResponse, EntityService, entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import {
  DashboardParameter, DashboardService, DashboardTree, DashboardVariableBusService, PageDataResponse, PageWidgetResult, PublishedState, WidgetInputs,
  declaredParameter,
} from '@attome/xrm/dashboard/data';
import { DashboardSectionViewComponent } from '../dashboard-section-view/dashboard-section-view.component';
import { nameIn } from '../words/dashboard-words';
import { DashboardFilterComponent } from './dashboard-filter.component';
import { FilterValues, addressOf, isHalf, narrowedField, parametersOf, startingValue, valuesAt } from './filter-values';

const DASHBOARD = 'attome_dashboard';

/** How often a page's numbers are asked for again, in minutes; 0 when never. */
export function refreshIntervalMinutes(page: EntityRecord | undefined): number {
  const raw = page?.data['settings'];
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  try {
    const minutes = Number((JSON.parse(raw) as { refresh_interval_minutes?: unknown }).refresh_interval_minutes);
    return Number.isFinite(minutes) && minutes >= 1 ? Math.floor(minutes) : 0;
  } catch {
    return 0;
  }
}

/** How often the "updated" text and the staleness check re-evaluate. */
const CLOCK_TICK_MS = 30_000;

interface Opened { state: PublishedState | null; tree: DashboardTree | null; parameters: DashboardParameter[] }

/**
 * A dashboard for reading: `/xrm/dashboard/view?id=…`, the home page, or
 * inside another record's form (`embedded`).
 *
 * **What it shows (D-521).** The published version, which never changes until
 * the next one is published; its draft only on request (`?draft=1`), which
 * takes the right to change the dashboard.
 *
 * **Where the numbers come from (D-522).** From the server, one request for
 * all widgets of a page. The filters send values, never conditions, and a
 * newer request cancels an older one.
 *
 * **What the address keeps.** On its own page the address holds the page that
 * is open and every filter that was changed, so a link, a bookmark and
 * another dashboard's click lead to the same numbers.
 *
 * **Choices in a widget.** A group chosen in one widget narrows those that
 * follow it; the choices stand above the widgets and can be taken back. They
 * live as long as this dashboard is open.
 *
 * **Refresh.** A page may ask for its numbers again every few minutes while it
 * can be seen, and at once when it comes back into view overdue. The numbers
 * stay until newer ones arrive; when that fails twice in a row the page says
 * so.
 */
@Component({
  selector:   'attome-dashboard-viewer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [DashboardFilterComponent, DashboardSectionViewComponent, MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  providers:  [DashboardVariableBusService],
  templateUrl: './dashboard-viewer.component.html',
  styles: `
    .fresh { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .75rem; margin: 0; color: var(--color-text-secondary); font-size: var(--text-label); }
    .fresh[data-stale] { color: var(--color-warning); }
    .fresh > button { margin-inline-start: auto; }
  `,
})
export class DashboardViewerComponent {
  private readonly entities   = inject(EntityService);
  private readonly dashboards = inject(DashboardService);
  private readonly router     = inject(Router);
  private readonly route      = inject(ActivatedRoute);
  private readonly lang       = inject(LangService);
  private readonly format     = inject(LocalFormat);
  private readonly names      = inject(RecordNames);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document   = inject(DOCUMENT);
  protected readonly bus      = inject(DashboardVariableBusService);

  /** Bound from `?id=` via `withComponentInputBinding()`. */
  readonly id = input<string | null>(null);
  /** True when nested inside another record's form. */
  readonly embedded = input(false);
  /** `?draft=1` — the editor's "Preview draft". */
  readonly draft = input<string | boolean | null>(null);
  readonly draftPreview = computed(() => [true, '1', 'true'].includes(this.draft() ?? false));

  readonly loading   = signal(true);
  readonly error     = signal<string | null>(null);
  readonly dashboard = signal<EntityRecordResponse | null>(null);
  /** `null` in draft preview; otherwise what the server says is published. */
  readonly publishedState = signal<PublishedState | null>(null);

  readonly pages            = signal<EntityRecord[]>([]);
  readonly selectedPageId   = signal<string | null>(null);
  private readonly sections = signal<EntityRecord[]>([]);
  readonly widgetsBySection = signal<ReadonlyMap<string, EntityRecord[]>>(new Map());

  /** Its name; one that is not published yet is named by its record. */
  protected readonly name = computed(() => {
    const id = this.id();
    const shown = this.dashboard();
    return (shown ? nameIn(shown.data, this.lang.current()) : id && this.names.record(DASHBOARD, id)) || this.lang.translate('dashboard.viewer.dashboardPickerLabel');
  });
  protected readonly about = computed(() => {
    const data = this.dashboard()?.data ?? {};
    return String((this.lang.current() === 'ar' && data['description_ar']) || data['description'] || '');
  });
  protected readonly listRoute = entityListRoute(DASHBOARD);
  protected readonly formRoute = entityFormRoute(DASHBOARD);
  protected readonly mayEdit = signal(false);

  /** One grid for the page; nested sections of older dashboards are flattened into it. */
  readonly canvasSection = computed(() => {
    const own = this.sections().filter(section => section.data['page_id'] === this.selectedPageId());
    const root = own.find(section => section.data['parent_section_id'] == null) ?? own.at(0);
    return root ? { ...root, data: { ...root.data, section_type: 'container', layout_mode: 'grid' } } : null;
  });
  private readonly pageWidgets = computed(() => this.widgetsBySection().get(this.canvasSection()?.id ?? '') ?? []);

  // ── Filters ──────────────────────────────────────────────────────────────
  /** The filters of what is shown: the published version's, or the draft's. */
  readonly parameters = signal<readonly DashboardParameter[]>([]);
  readonly filterValues = signal<FilterValues>({});
  readonly visibleParameters = computed(() => this.parameters().filter(one => one.page_id == null || one.page_id === this.selectedPageId()));
  protected readonly filters = computed(() => this.visibleParameters().map(parameter => ({
    parameter, value: this.filterValues()[parameter.name] ?? '', narrows: narrowedField(parameter.name, this.pageWidgets()),
  })));
  readonly narrowed = computed(() => this.visibleParameters().some(one => (this.filterValues()[one.name] ?? '') !== startingValue(one)));
  /** The filters' values the way the server takes them. */
  readonly parameterValues = computed(() => parametersOf(this.visibleParameters(), this.filterValues()));

  // ── Numbers ──────────────────────────────────────────────────────────────
  /** What each widget of the page shows, by its id; `null` while it is asked for. */
  readonly results = signal<ReadonlyMap<string, PageWidgetResult> | null>(null);
  readonly dataError = signal<string | null>(null);
  private readonly requests = new Subject<{ dashboardId: string; pageId: string; inputs: WidgetInputs; background: boolean }>();

  /** When the page's numbers last arrived. */
  readonly loadedAt = signal<Date | null>(null);
  readonly refreshing = signal(false);
  /** Newer numbers could not be had; the last ones are still shown. */
  readonly refreshFailed = signal(false);
  /** P5-T2: the page reads more than the budget allows (the server says how many). */
  readonly overQueryBudget = signal<number | null>(null);
  readonly now = signal(Date.now());

  readonly refreshMinutes = computed(() => refreshIntervalMinutes(this.pages().find(page => page.id === this.selectedPageId())));
  /** Two refresh intervals without newer numbers. */
  readonly stale = computed(() => {
    const minutes = this.refreshMinutes();
    const loaded = this.loadedAt();
    return minutes > 0 && !!loaded && this.now() - loaded.getTime() > 2 * minutes * 60_000;
  });
  protected readonly loadedAtText = computed(() => this.format.time(this.loadedAt()));

  /** It has this address to itself, so the address says which page and filters are shown. */
  protected readonly routed = this.route.component === DashboardViewerComponent;

  constructor() {
    this.requests.pipe(
      switchMap(({ dashboardId, pageId, inputs, background }) => this.dashboards.pageData(dashboardId, pageId, inputs).pipe(
        map(answer => ({ answer, message: '', background })),
        catchError((e: ApiError) => of({ answer: null, message: this.lang.errorText(e), background })),
      )),
      takeUntilDestroyed(),
    ).subscribe(({ answer, message, background }) => this.receive(answer, message, background));

    effect(onCleanup => {
      const id = this.id();
      const draft = this.draftPreview();
      const opening = untracked(() => this.open(id, draft));
      onCleanup(() => opening.unsubscribe());
    });
    if (this.routed) this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(address => this.follow(address));

    this.entities.getSchema(DASHBOARD).pipe(takeUntilDestroyed()).subscribe({
      next: schema => this.mayEdit.set(actionAllowed(schema.allowed_actions, 'update')), error: () => this.mayEdit.set(false),
    });

    // The page's refresh interval, re-armed when the page or its interval changes.
    effect(onCleanup => {
      const minutes = this.refreshMinutes();
      if (minutes <= 0 || !this.selectedPageId()) return;
      const timer = setInterval(() => {
        if (this.document.visibilityState !== 'hidden') this.refresh();
      }, minutes * 60_000);
      const onVisible = (): void => {
        const loaded = this.loadedAt();
        if (this.document.visibilityState === 'visible' && loaded && Date.now() - loaded.getTime() >= minutes * 60_000) this.refresh();
      };
      this.document.addEventListener('visibilitychange', onVisible);
      onCleanup(() => {
        clearInterval(timer);
        this.document.removeEventListener('visibilitychange', onVisible);
      });
    });

    const clock = setInterval(() => this.now.set(Date.now()), CLOCK_TICK_MS);
    this.destroyRef.onDestroy(() => clearInterval(clock));
  }

  /** Reads the dashboard and shows the page and the filters its address names. */
  protected open(id = this.id(), draft = this.draftPreview()): Subscription {
    this.error.set(null);
    this.dashboard.set(null);
    this.pages.set([]);
    this.parameters.set([]);
    this.selectedPageId.set(null);
    for (const { variable } of this.bus.choices()) this.bus.clear(variable);
    this.loading.set(!!id);
    if (!id) {
      if (this.routed) void this.router.navigate(this.listRoute, { replaceUrl: true });
      return Subscription.EMPTY;
    }
    const asked: Observable<Opened> = draft
      ? forkJoin([this.dashboards.loadTree(id), this.draftParameters(id)]).pipe(map(([tree, parameters]) => ({ state: null, tree, parameters })))
      : this.dashboards.loadPublished(id);
    return asked.subscribe({
      next: opened => this.show(opened),
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  /** A draft whose filters cannot be read still shows its page, with every filter at its start. */
  private draftParameters(id: string): Observable<DashboardParameter[]> {
    return this.entities.list('dashboard_parameter', { filters: [{ field: 'dashboard_id', op: 'eq', value: id }], limit: 100 }).pipe(
      map(found => found.data.map(row => declaredParameter(row.id, row.data))),
      catchError(() => of([])),
    );
  }

  private show({ state, tree, parameters }: Opened): void {
    const address = this.routed ? this.route.snapshot.queryParamMap : null;
    this.publishedState.set(state);
    this.parameters.set(parameters);
    this.filterValues.set(valuesAt(parameters, address));
    this.dashboard.set(tree?.dashboard ?? null);
    // One that is hidden is for the people who are still working on it.
    this.pages.set((tree?.pages ?? []).filter(page => page.data['is_visible'] !== false));
    this.sections.set(tree?.sections ?? []);
    this.widgetsBySection.set(tree?.widgetsBySection ?? new Map());
    this.loading.set(false);
    const page = this.pageAt(address);
    if (page) this.turnTo(page);
  }

  /** The page an address names, or the first one. */
  private pageAt(address: ParamMap | null): string | undefined {
    return (this.pages().find(page => page.id === address?.get('page')) ?? this.pages().at(0))?.id;
  }

  /** Another link to this same dashboard was opened: its page and filters are shown. */
  private follow(address: ParamMap): void {
    if (this.loading() || address.get('id') !== this.id()) return;
    const values = valuesAt(this.parameters(), address);
    const page = this.pageAt(address);
    const now = this.filterValues();
    if (!page || (page === this.selectedPageId() && this.parameters().every(({ name }) => values[name] === now[name]))) return;
    this.filterValues.set(values);
    this.turnTo(page);
  }

  private turnTo(pageId: string): void {
    this.selectedPageId.set(pageId);
    this.loadPageData();
  }

  selectPage(pageId: string): void {
    this.turnTo(pageId);
    this.writeAddress();
  }

  setFilterValue(parameter: Pick<DashboardParameter, 'name' | 'parameter_type'>, value: string): void {
    this.filterValues.update(values => ({ ...values, [parameter.name]: value }));
    if (isHalf(parameter, value)) return;
    this.loadPageData();
    this.writeAddress();
  }

  /** Puts every filter of the page back to what it starts with. */
  resetFilters(): void {
    this.filterValues.update(values => ({ ...values, ...valuesAt(this.visibleParameters(), null) }));
    this.loadPageData();
    this.writeAddress();
  }

  private writeAddress(): void {
    if (!this.routed) return;
    const page = this.selectedPageId() === this.pages().at(0)?.id ? null : this.selectedPageId();
    void this.router.navigate([], {
      relativeTo: this.route, queryParams: { page, ...addressOf(this.parameters(), this.filterValues()) }, queryParamsHandling: 'merge', replaceUrl: true,
    });
  }

  /** Asks for the page's numbers again and keeps the present ones until they arrive. */
  refresh(): void { this.loadPageData(true); }

  /** One request for every widget of the page. */
  private loadPageData(background = false): void {
    const dashboardId = this.id();
    const pageId = this.selectedPageId();
    if (!dashboardId || !pageId) return;
    const keep = background && this.results() !== null;
    if (keep) {
      this.refreshing.set(true);
    } else {
      this.results.set(null);
      this.loadedAt.set(null);
      this.refreshFailed.set(false);
      this.dataError.set(null);
    }
    const chosen = [...this.bus.values()].filter(([, value]) => value !== undefined && value !== null).map(([name, value]) => [name, String(value)]);
    this.requests.next({
      dashboardId, pageId, background: keep,
      inputs: { parameters: this.parameterValues(), cross_filters: Object.fromEntries(chosen), preview: this.draftPreview() },
    });
  }

  private receive(answer: PageDataResponse | null, message: string, background: boolean): void {
    this.refreshing.set(false);
    if (answer) {
      this.dataError.set(null);
      this.refreshFailed.set(false);
      this.results.set(new Map(answer.widgets.map(widget => [widget.widget_id, widget])));
      this.overQueryBudget.set(answer.over_query_budget ? answer.reads : null);
      this.loadedAt.set(new Date());
      this.now.set(Date.now());
    } else if (background && this.results() !== null) {
      this.refreshFailed.set(true);
    } else {
      this.dataError.set(message);
      this.results.set(new Map());
    }
  }

  protected pageName(page: EntityRecord): string { return nameIn(page.data, this.lang.current()); }
}
