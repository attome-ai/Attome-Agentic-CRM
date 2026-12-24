import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import {
  CanvasComponent, type CanvasNode, type DesignCheck, DesignChecksComponent, type DesignDevice, DesignerComponent, PartDirective, type PartField, PartSettingsComponent, PartsComponent, type Tool, ToolListComponent,
  designError,
} from '@attome/xrm/canvas';
import { entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import {
  DashboardFilterComponent, type DashboardProblem, DashboardWidgetViewComponent, type NarrowedField, nameIn, parametersOf, problemsOf, startingValue,
} from '@attome/xrm/dashboard';
import { type DashboardParameter, DashboardService, type PageWidgetResult, type WidgetDataResponse } from '@attome/xrm/dashboard/data';
import { firstValueFrom } from 'rxjs';

import { BoardFiltersComponent } from './board-filters.component';
import { BoardPageComponent } from './board-page.component';
import { BoardPlacing } from './board-placing';
import { DashboardDesign } from './dashboard-design';
import { type Board, type BoardFault, type BoardFilter, type BoardPage, type BoardWidget, asParameter, faultsOf, filtersOf, newPage, newWidget, spoken, without } from './dashboard-doc';
import { DashboardSources } from './dashboard-sources';
import { DashboardStore, filterNames } from './dashboard-store';
import type { Place } from './layout';
import { type Question, WidgetAnswers } from './widget-answers';
import { WidgetClickComponent } from './widget-click.component';
import { WidgetContentComponent } from './widget-content.component';
import { GROUPS, KINDS, type WidgetKind, drawnAs, kindOf, lacking } from './widget-kinds';
import { WidgetLookComponent } from './widget-look.component';
import { WidgetNarrowingComponent } from './widget-narrowing.component';
import { WidgetNumbersComponent } from './widget-numbers.component';
import { WidgetPlaceComponent } from './widget-place.component';
import { WidgetRowsComponent } from './widget-rows.component';

const DASHBOARD = 'attome_dashboard';
const DEVICES: readonly DesignDevice[] = ['desktop', 'tablet', 'phone'];
/** How long after the last change the numbers are worked out again. */
const PAUSE_MS = 400;
/** What says nothing about the numbers themselves. */
const NOT_ASKED = ['drill_levels', 'drill_through', 'aggregate_only'] as const;
/** What is missing in these can only be chosen once the rows are known. */
const KNOWN_FROM_ROWS: ReadonlySet<string> = new Set(['dates', 'cohort']);

/** One line under "Before you publish". */
interface Check { key: string; words: string; stops: boolean; page?: BoardPage; widget?: BoardWidget; filter?: BoardFilter }

/**
 * P5-T1 — the dashboard designer, at `/xrm/dashboard/:id/design` (`?page=`
 * opens one of its pages): each page as people see it, with its real
 * numbers. Widgets come from the palette, move by pointer or key over the
 * page's grid, and say what they show in the settings beside them; with
 * nothing chosen, the filters of the dashboard are there.
 *
 * Saving writes the draft (`DashboardStore`); what people see changes only
 * when the dashboard is published: here for a personal one, after a review
 * on its form for one that is shared.
 */
@Component({
  selector: 'xrm-dashboard-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BoardFiltersComponent, BoardPageComponent, CanvasComponent, DashboardFilterComponent, DashboardWidgetViewComponent, DesignChecksComponent, DesignerComponent, MessageComponent, PartDirective,
    PartSettingsComponent, PartsComponent, RouterLink, ToolListComponent, TranslatePipe, WidgetClickComponent, WidgetContentComponent, WidgetLookComponent, WidgetNarrowingComponent,
    WidgetNumbersComponent, WidgetPlaceComponent, WidgetRowsComponent,
  ],
  providers: [BoardPlacing, DashboardDesign, DashboardSources, DashboardStore, WidgetAnswers],
  templateUrl: './dashboard-designer.component.html',
  styleUrl: './dashboard-designer.component.css',
})
export class DashboardDesignerComponent {
  private readonly api = inject(DashboardService);
  private readonly lang = inject(LangService);
  private readonly answers = inject(WidgetAnswers);
  protected readonly store = inject(DashboardStore);
  protected readonly design = inject(DashboardDesign);
  protected readonly placing = inject(BoardPlacing);

  /** The dashboard (route parameter), and the page that opens first. */
  readonly id = input.required<string>();
  readonly page = input<string | undefined>(undefined);

  protected readonly canvas = viewChild(CanvasComponent);
  protected readonly preview = signal<boolean | null>(false);
  protected readonly devices = DEVICES;
  protected readonly device = signal<DesignDevice>('desktop');
  protected readonly language = signal<'en' | 'ar' | null>(this.lang.current() === 'ar' ? 'ar' : 'en');
  protected readonly inWords = computed<'en' | 'ar'>(() => this.language() ?? 'en');
  protected readonly listRoute = entityListRoute(DASHBOARD).join('/');
  protected readonly formRoute = entityFormRoute(DASHBOARD).join('/');

  readonly initial = signal<Board | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly missing = signal(false);
  /** Something was saved here since the dashboard was opened. */
  protected readonly saved = signal(false);

  protected readonly heading = computed(() => { const about = this.store.about(); return about ? this.design.nameIn(about) : ''; });
  /** Only its owner sees it, so it needs nobody's approval; undefined until it is known. */
  protected readonly personal = computed(() => { const about = this.store.about(); return about ? about.visibility === 'private' : undefined; });

  // ── Its pages ────────────────────────────────────────────────

  protected called(page: BoardPage): string { return nameIn(page.props, this.inWords()) || this.design.say('page'); }
  protected showPage(id: string): void {
    this.design.open(id);
    this.canvas()?.select(this.design.pagePath());
  }
  protected addPage(): void {
    const at = this.design.pages().length;
    const page = newPage({ name: this.design.say('newPage', { n: at + 1 }), name_ar: '' });
    if (!this.design.exec({ op: 'add', path: `/root/children/${at}`, value: page })) return;
    this.showPage(page.id);
  }
  /** Shows the page of what was chosen. */
  protected follow(paths: readonly string[]): void {
    const at = paths.at(-1)?.split('/children/')[1];
    const page = at === undefined ? null : this.design.pages()[Number(at)];
    if (page) this.design.open(page.id);
  }

  // ── What can be added ────────────────────────────────────────

  protected readonly palette = computed(() => GROUPS.map(key => ({ key, tools: KINDS.filter(({ group }) => group === key).map(kind => this.tool(kind)) })));
  private tool(kind: WidgetKind): Tool {
    const make = (): CanvasNode => newWidget(kind);
    return {
      key: kind.type, icon: 'las la-chart-bar', picture: kind.picture, label: this.design.kindName(kind.type), note: this.design.say(`kindNotes.${kind.type}`), make,
      add: () => this.design.add([make() as unknown as BoardWidget]),
    };
  }

  // ── Drawing it ───────────────────────────────────────────────

  /** Widgets stand freely on a page, so the canvas puts nothing into anything. */
  protected readonly nowhere = (): boolean => false;
  protected readonly isPage = (node: CanvasNode): boolean => node['type'] === 'page';
  protected pageOf(node: object): BoardPage { return node as BoardPage; }
  protected widgetOf(node: object): BoardWidget { return node as BoardWidget; }
  protected isChosen(id: string): boolean { return this.design.chosen().some(widget => widget.id === id); }
  /** Widgets are arranged on a wide screen; the smaller ones follow from it. */
  protected readonly arranges = computed(() => this.device() === 'desktop' && !this.preview());

  protected gridOf({ props: { grid } }: BoardPage): string { return `--dd-columns: ${grid.columns}; --dd-row: ${grid.row_height}px; --dd-gap: ${grid.gap}px`; }
  protected area({ col, row, w, h }: Place): string { return `${row + 1} / ${col + 1} / span ${h} / span ${w}`; }

  private readonly reading = computed(() => new Map(this.design.inOrder(this.design.page()).map(({ id }, at) => [id, at])));
  protected readonly placeOf = (node: CanvasNode): string => {
    if (node['type'] !== 'widget') return '';
    const at = this.placing.placeOf(node as unknown as BoardWidget);
    if (this.device() === 'desktop') return `grid-area: ${this.area(at)}`;
    const wide = this.device() === 'tablet' && at.w > (this.design.page()?.props.grid.columns ?? 1) / 2;
    return `grid-area: auto / auto / span ${at.h} / span ${wide ? 2 : 1}; order: ${this.reading().get(String(node['id'])) ?? 0}`;
  };

  /** Why a widget has nothing to show yet; nothing for one that has. */
  protected lacks({ props }: BoardWidget): string {
    const key = lacking(props);
    return key ? this.design.say(`lacks.${key}`) : '';
  }

  /** A widget as the viewer draws it, in the language of the stage; the same one until something of it changes. */
  private readonly drawn = computed(() => { this.inWords(); return new WeakMap<BoardWidget, EntityRecord>(); });
  protected recordOf(widget: BoardWidget): EntityRecord {
    const known = this.drawn().get(widget);
    if (known) return known;
    const { kind, config, name, name_ar } = widget.props;
    const [words, text] = [nameIn({ name, name_ar }, this.inWords()), nameIn({ name: config.content, name_ar: config.content_ar }, this.inWords())];
    const record: EntityRecord = {
      id: widget.id, entity_id: '', row_version: 0, created_at: '', updated_at: '',
      data: { widget_type: kind, name: words, name_ar: words, config: JSON.stringify(text ? { ...config, content: text, content_ar: text } : config) },
    };
    this.drawn().set(widget, record);
    return record;
  }

  /** What the server said about a widget; a text and a line need nobody to work them out. */
  protected resultOf({ id, props: { kind } }: BoardWidget): PageWidgetResult | null {
    const shows = kindOf(kind)?.shows;
    if (shows !== 'text' && shows !== 'nothing') return this.answers.of(id);
    return { widget_id: id, data: { render_kind: shows === 'text' ? 'text' : 'divider', data_class: 'none' } as WidgetDataResponse };
  }
  protected askAgain({ id }: BoardWidget, event: Event): void {
    event.stopPropagation();
    this.answers.again(id);
  }

  // ── Its filters at work ──────────────────────────────────────

  protected readonly openFilter = signal<string | null>(null);
  /** What somebody set a filter to, to see its effect; nothing of it is saved. */
  private readonly tried = signal<Readonly<Record<string, string>>>({});
  protected setValue(filter: string, value: string): void { this.tried.update(all => ({ ...all, [filter]: value })); }
  private valueOf(filter: BoardFilter): string { return this.tried()[filter.id] ?? startingValue(asParameter(filter)); }

  protected readonly controls = computed(() => this.design.filters().map(filter => {
    const name = nameIn(filter, this.inWords()) || this.design.filterName(filter);
    return { id: filter.id, parameter: { ...asParameter(filter), name, name_ar: name } satisfies DashboardParameter, value: this.valueOf(filter), narrows: this.narrowedBy(filter) };
  }));
  private narrowedBy({ id }: BoardFilter): NarrowedField | null {
    for (const { props } of this.design.page()?.children ?? []) {
      const [entity, field] = [props.config.data?.source, props.bindings.find(({ source, name }) => source === 'parameter' && name === id)?.field];
      if (entity && field) return { entity, field };
    }
    return null;
  }

  /** What the server is asked for the widgets of the open page. */
  private readonly questions = computed<Question[]>(() => {
    const [about, board, page] = [this.store.about(), this.design.board(), this.design.page()];
    if (!about || !board || !page) return [];
    const nameOf = filterNames(board, page);
    const filters = filtersOf(board, page);
    return page.children.flatMap((widget): Question[] => {
      const { kind, view, query, bindings } = widget.props;
      const missing = lacking(widget.props);
      const shows = kindOf(kind)?.shows;
      if ((missing && !KNOWN_FROM_ROWS.has(missing)) || shows === 'text' || shows === 'nothing') return [];
      const tied = filters.filter(({ id }) => bindings.some(({ source, name }) => source === 'parameter' && name === id));
      const parameters = tied.map(asParameter);
      return [{
        id: widget.id, dashboard: about.id,
        widget: {
          widget_type: kind, config: without(spoken(widget, page, nameOf).config, ...NOT_ASKED), view_id: view, query_id: query,
          filters: parameters.map(({ name, parameter_type, default_value }) => ({ name, parameter_type, default_value })),
          parameters: parametersOf(parameters, Object.fromEntries(tied.map(filter => [filter.name, this.valueOf(filter)]))),
          timezone: String(page.props.settings['timezone'] ?? '') || null,
        },
      }];
    });
  });

  // ── The chosen widget ────────────────────────────────────────

  protected readonly nameFields = computed<PartField[]>(() => (this.design.kind()?.shows === 'nothing' ? [] : [
    { key: 'name', label: this.design.say('nameEn') }, { key: 'name_ar', label: this.design.say('nameAr') },
  ]));
  /** The other looks what it shows can have; none for one that has a single look. */
  protected readonly alike = computed(() => {
    const kind = this.design.kind();
    if (!kind || (kind.shows !== 'numbers' && kind.shows !== 'rows')) return null;
    return KINDS.filter(({ shows }) => shows === kind.shows);
  });
  protected drawAs(type: string): void {
    const [kind, widget] = [kindOf(type), this.design.widget()];
    if (!kind || !widget) return;
    const { data, ...rest } = widget.props.config;
    this.design.change({ kind: type, config: data ? { ...rest, data: drawnAs(kind, data) } : rest });
  }

  protected onChanged(doc: unknown): void {
    this.design.board.set(doc as Board);
    this.notice.set(null);
  }

  /** Copy, paste and duplicate, as everywhere; what is typed into a field stays the field's own. */
  protected onKey(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || (event.target as HTMLElement).matches('input, textarea, select, [contenteditable]')) return;
    const key = event.key.toLowerCase();
    if (key === 'c') this.design.copy();
    else if (key === 'v') this.design.paste();
    else if (key === 'd') {
      event.preventDefault();
      this.design.duplicate();
    }
  }

  // ── What is left to look at ──────────────────────────────────

  /** What the server found when the dashboard was last saved. */
  private readonly problems = signal<readonly DashboardProblem[]>([]);

  protected readonly checks = computed<Check[]>(() => {
    const board = this.design.board();
    if (!board) return [];
    const own = faultsOf(board).map((fault): Check => ({ ...fault, stops: fault.level === 'error', words: this.words(fault) }));
    const said = new Set(own.map(({ widget }) => widget?.id));
    return [...own, ...this.problems().flatMap((problem): Check[] => {
      const page = this.design.pages().find(({ id, children }) => this.store.recordOf(id) === problem.page || children.some(one => this.store.recordOf(one.id) === problem.widget));
      const widget = problem.widget ? page?.children.find(({ id }) => this.store.recordOf(id) === problem.widget) : undefined;
      // What is missing in a widget was said already, in better words.
      if (widget && said.has(widget.id)) return [];
      const where = widget ? this.design.nameOf(widget) : page ? this.design.nameOf(page) : '';
      return [{ key: 'server', stops: problem.blocks, page, widget, words: where ? this.lang.translate('dashboardForm.problemAt', { where, what: problem.words }) : problem.words }];
    })];
  });
  private words({ key, page, widget, filter }: BoardFault): string {
    const name = filter ? this.design.filterName(filter) : widget ? this.design.nameOf(widget) : page ? this.design.nameOf(page) : '';
    return widget ? this.lang.translate('dashboardForm.problemAt', { where: name, what: this.design.say(`lacks.${key}`) }) : this.design.say(`faults.${key}`, { name });
  }

  protected readonly left = computed(() => this.checks().map((check): DesignCheck => ({
    key: check.key, level: check.stops ? 'error' : 'warning', words: check.words, ...(check.page || check.filter ? { show: () => this.show(check) } : {}),
  })));

  private show({ page, widget, filter }: Check): void {
    if (filter) {
      this.canvas()?.select(null);
      this.openFilter.set(filter.id);
      return;
    }
    if (page) this.design.open(page.id);
    this.canvas()?.select(this.design.pathOf((widget ?? page)?.id ?? ''));
  }

  // ── Saving ───────────────────────────────────────────────────

  protected readonly dirty = computed(() => this.canvas()?.stack().dirty() ?? false);

  constructor() {
    const { design, answers, store } = this;
    design.connect(this.canvas);
    inject(UnsavedWork).watch(() => this.dirty());
    effect(() => {
      const id = this.id();
      untracked(() => this.load(id));
    });
    effect(() => { const page = this.page(); if (page) untracked(() => design.open(page)); });
    // The numbers, a moment after the last change.
    effect(onCleanup => {
      const questions = this.questions();
      const asking = setTimeout(() => answers.ask(questions), untracked(() => answers.any()) ? PAUSE_MS : 0);
      onCleanup(() => clearTimeout(asking));
    });
    // Everything the widgets of the page name, by its real name.
    effect(() => {
      const shown = new Set((design.page()?.children ?? []).map(({ props }) => kindOf(props.kind)?.shows));
      const lists = (design.page()?.children ?? []).filter(({ props }) => props.view).map(widget => design.entityOf(widget)).filter(type => !!type);
      if (!store.about()) return;
      untracked(() => {
        const { sources } = design;
        sources.types.need();
        if (shown.has('rows')) sources.queries.need();
        if (shown.has('metrics')) sources.metrics.need();
        lists.forEach(type => sources.needLists(type ?? ''));
      });
    });
  }

  protected save(): void { void this.saving(); }

  /** Writes the draft. True once all of it is there. */
  private async saving(): Promise<boolean> {
    const [board, stack] = [this.design.board(), this.canvas()?.stack()];
    if (!board || !stack || this.busy()) return false;
    const stops = this.checks().find(check => check.stops && check.key !== 'server');
    if (stops) {
      this.error.set(this.lang.translate('canvas.fixFirst'));
      this.show(stops);
      return false;
    }
    const pending = stack.pending().length;
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      await this.store.save(board);
      stack.saved(pending);
      this.saved.set(true);
      this.problems.set(problemsOf(await firstValueFrom(this.api.healthCheck(this.id())), this.lang));
      return true;
    } catch (e) {
      this.error.set(designError(this.lang, e as ApiError));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /** A personal dashboard: what is saved is what its owner sees from now on, unless something keeps it from working. */
  protected publish(): void { void this.publishing(); }
  private async publishing(): Promise<void> {
    if (!(await this.saving())) return;
    const stops = this.checks().find(check => check.stops);
    if (stops) {
      this.error.set(this.lang.translate('canvas.fixFirst'));
      this.show(stops);
      return;
    }
    this.busy.set(true);
    try {
      await this.store.publishPersonal();
      this.notice.set(this.design.say('published'));
    } catch (e) {
      this.error.set(designError(this.lang, e as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  // ── Opening ──────────────────────────────────────────────────

  protected load(id: string): void {
    this.error.set(null);
    this.notice.set(null);
    this.missing.set(false);
    this.saved.set(false);
    this.problems.set([]);
    this.tried.set({});
    this.initial.set(null);
    this.answers.forget();
    this.store.load(id).subscribe({
      next: board => {
        this.design.board.set(board);
        this.initial.set(board);
      },
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }
}
