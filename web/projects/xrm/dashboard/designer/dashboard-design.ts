import { Injectable, type Signal, computed, effect, inject, signal } from '@angular/core';
import { LangService, LocalFormat, newId } from '@attome/base';
import { type EntitySchema, choiceText } from '@attome/xrm';
import type { CanvasComponent, CanvasNode, EditCommand } from '@attome/xrm/canvas';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardWords, nameIn } from '@attome/xrm/dashboard';

import { type Binding, type BoardFilter, type BoardPage, type BoardWidget, type Board, type Numbers, type PageProps, type Settings, type WidgetProps, filtersOf, narrowed } from './dashboard-doc';
import { DashboardSources } from './dashboard-sources';
import { type WidgetField, fieldsOf } from './fields';
import { type Place, freePlace, inOrder, settled } from './layout';
import { type WidgetKind, kindOf, levelsFrom, sayable } from './widget-kinds';
import { WidgetAnswers } from './widget-answers';

/** Widgets somebody copied, for another page or another dashboard. */
@Injectable({ providedIn: 'root' })
export class CopiedWidgets { readonly all = signal<readonly BoardWidget[]>([]); }

/**
 * The dashboard on the stage, what of it is chosen, and every change to it.
 * The settings beside the stage read and change it here; a change is an edit
 * command on the canvas, so each can be taken back.
 */
@Injectable()
export class DashboardDesign {
  readonly sources = inject(DashboardSources);
  readonly answers = inject(WidgetAnswers);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(DashboardWords);

  private readonly drawn = signal<Signal<CanvasComponent | undefined> | null>(null);
  readonly canvas = computed(() => this.drawn()?.());
  /** The dashboard as it is right now. */
  readonly board = signal<Board | null>(null);
  readonly pages = computed(() => this.board()?.root.children ?? []);

  connect(canvas: Signal<CanvasComponent | undefined>): void { this.drawn.set(canvas); }

  // ── The page on the stage ────────────────────────────────────

  private readonly opened = signal<string | null>(null);
  readonly pageAt = computed(() => Math.max(0, this.pages().findIndex(({ id }) => id === this.opened())));
  readonly page = computed<BoardPage | null>(() => this.pages().at(this.pageAt()) ?? null);
  readonly pagePath = computed(() => `/root/children/${this.pageAt()}`);
  /** The filters people see on it. */
  readonly filters = computed(() => filtersOf(this.board(), this.page()));

  open(page: string | null): void { this.opened.set(page); }

  // ── What is chosen ───────────────────────────────────────────

  private readonly focus = computed(() => this.canvas()?.focus() ?? null);
  readonly widget = computed(() => { const node = this.focus()?.node; return node?.['type'] === 'widget' ? node as unknown as BoardWidget : null; });
  readonly chosenPage = computed(() => { const node = this.focus()?.node; return node?.['type'] === 'page' ? node as unknown as BoardPage : null; });
  /** Every chosen widget of the page. */
  readonly chosen = computed(() => {
    const ids = new Set((this.canvas()?.chosen() ?? []).map(({ node }) => node['id']));
    return (this.page()?.children ?? []).filter(({ id }) => ids.has(id));
  });
  readonly kind = computed(() => kindOf(this.widget()?.props.kind ?? ''));

  // ── The record types it is about ─────────────────────────────

  private readonly schemas = signal<ReadonlyMap<string, EntitySchema>>(new Map());
  private readonly fieldLists = computed(() => {
    const [words, locale] = [(name: string): string => this.lang.translate(`recordList.columns.${name}`), this.lang.intlLocale()];
    return new Map([...this.schemas()].map(([type, schema]) => [type, fieldsOf(schema, words, locale)] as const));
  });

  /** The fields of a record type that some widget of the page is about; none until they are known. */
  fieldsIn(entity: string | null | undefined): readonly WidgetField[] { return this.fieldLists().get(entity ?? '') ?? []; }

  /** The record type the chosen widget is about, and its fields. */
  readonly entity = computed(() => { const widget = this.widget(); return widget && this.entityOf(widget); });
  readonly schema = computed(() => this.schemas().get(this.entity() ?? '') ?? null);
  readonly fields = computed(() => this.fieldsIn(this.entity()));
  labelOf(field: string | undefined): string { return field ? this.fields().find(({ name }) => name === field)?.label ?? choiceText(field, null, 'en') : ''; }

  constructor() {
    const entities = inject(EntityService);
    const asked = new Set<string>();
    const types = computed(() => [...new Set((this.page()?.children ?? []).map(widget => this.entityOf(widget)).filter(type => !!type))]);
    effect(() => {
      const lang = this.lang.current();
      for (const type of types()) {
        const key = `${lang} ${type}`;
        if (!type || asked.has(key)) continue;
        asked.add(key);
        entities.getSchema(type).subscribe({ next: schema => this.schemas.update(all => new Map(all).set(type, schema)), error: () => asked.delete(key) });
      }
    });
  }

  /** What a widget's records are; for a list the server says it. */
  entityOf({ id, props }: BoardWidget): string | null {
    if (props.config.data) return props.config.data.source || null;
    const said = this.answers.of(id)?.data?.query?.metadata as { entity_logical_name?: string | null } | undefined;
    return said?.entity_logical_name ?? null;
  }

  // ── Changing it ──────────────────────────────────────────────

  /** One step that undo takes back; `select` says what is chosen after it. */
  exec(change: EditCommand | readonly EditCommand[], select?: string, typing = false): boolean {
    return this.canvas()?.exec(change, select, typing) ?? false;
  }
  endTyping(): void { this.canvas()?.stack().endTyping(); }

  /** Changes the chosen widget. While nobody named it, it is called after what it shows. */
  change(props: Partial<WidgetProps>, typing = false): void {
    const [widget, focus] = [this.widget(), this.focus()];
    if (!widget || !focus) return;
    const next: WidgetProps = { ...widget.props, ...props };
    this.exec({ op: 'set', path: `${focus.path}/props`, value: 'name' in props || 'name_ar' in props ? next : { ...next, ...this.renamed(widget.props, next) } }, undefined, typing);
  }
  /** What a chart counts; what it could no longer say with it goes. */
  setNumbers(numbers: Numbers, typing = false): void {
    const [kind, widget] = [this.kind(), this.widget()];
    if (!kind || !widget) return;
    const data = sayable(kind, numbers);
    this.setConfig({ data, drill_levels: levelsFrom(data.group, widget.props.config.drill_levels) }, typing);
  }
  setConfig(config: Settings, typing = false): void {
    const now = this.widget()?.props.config;
    // What is unset is not written down.
    if (now) this.change({ config: Object.fromEntries(Object.entries({ ...now, ...config }).filter(([, value]) => value !== undefined)) }, typing);
  }

  changePage(props: Partial<PageProps>, typing = false): void {
    const [page, focus] = [this.chosenPage(), this.focus()];
    if (page && focus) this.exec({ op: 'set', path: `${focus.path}/props`, value: { ...page.props, ...props } }, undefined, typing);
  }

  /** Narrows a widget by something outside it, or no longer. */
  narrow(widget: BoardWidget, by: Pick<Binding, 'source' | 'name'>, to: Pick<Binding, 'field' | 'op'> | null): void {
    const path = this.pathOf(widget.id);
    if (path) this.exec({ op: 'set', path: `${path}/props/bindings`, value: narrowed(widget.props.bindings, by, to) });
  }

  changeFilter(id: string, change: Partial<BoardFilter>, typing = false): void {
    const at = this.board()?.filters.findIndex(filter => filter.id === id) ?? -1;
    if (at >= 0) this.exec({ op: 'set', path: `/filters/${at}`, value: { ...this.board()?.filters[at], ...change } }, undefined, typing);
  }

  /** Chooses one widget. */
  choose(id: string): void {
    const path = this.pathOf(id);
    if (path) this.canvas()?.select(path);
  }
  /** The new widget that is being dragged in from the palette. */
  dragged(): BoardWidget | null {
    const node = this.canvas()?.dragging();
    return node && !node.from && node.node['type'] === 'widget' ? node.node as unknown as BoardWidget : null;
  }

  pathOf(id: string): string | null { return this.canvas()?.placed().find(({ node }) => node['id'] === id)?.path ?? null; }

  /** Puts widgets on the open page: each into the first gap that takes it, or one `where` it was dropped, and the others make room. */
  add(widgets: readonly BoardWidget[], where?: Pick<Place, 'col' | 'row'>): boolean {
    const page = this.page();
    if (!page || !widgets.length) return false;
    const taken = page.children.map(({ props }) => props.at);
    const placed = widgets.map((widget): BoardWidget => {
      const at = where ? { ...widget.props.at, ...where } : freePlace(taken, widget.props.at, page.props.grid.columns);
      taken.push(at);
      return { ...widget, props: { ...widget.props, at } };
    });
    const [first, list] = [page.children.length, `${this.pagePath()}/children`];
    const room = settled(new Map([...page.children, ...placed].map(({ id, props }) => [id, props.at])), new Set(where ? placed.map(({ id }) => id) : page.children.map(({ id }) => id)));
    return this.exec([
      ...this.moves(page, room),
      ...placed.map((value, n): EditCommand => ({ op: 'add', path: `${list}/${first + n}`, value })),
    ], `${list}/${first + placed.length - 1}`);
  }

  /** What it takes to put the open page's widgets into these places. */
  moves(page: BoardPage, places: ReadonlyMap<string, Place>): EditCommand[] {
    return page.children.flatMap(({ id, props: { at } }, n): EditCommand[] => {
      const to = places.get(id);
      return !to || (to.col === at.col && to.row === at.row && to.w === at.w && to.h === at.h) ? [] : [{ op: 'set', path: `${this.pagePath()}/children/${n}/props/at`, value: to }];
    });
  }

  /** Takes what is chosen to another page, each into the first gap there. */
  moveTo(page: string): void {
    const [from, at] = [this.page(), this.pages().findIndex(({ id }) => id === page)];
    const [to, moving] = [this.pages()[at], this.chosen()];
    if (!from || !to || to.id === from.id || !moving.length) return;
    const taken = to.children.map(({ props }) => props.at);
    const list = `/root/children/${at}/children`;
    const leaving = moving.map(({ id }) => from.children.findIndex(one => one.id === id)).sort((a, b) => b - a);
    const arriving = moving.map((widget, n): EditCommand => {
      const place = freePlace(taken, widget.props.at, to.props.grid.columns);
      taken.push(place);
      return { op: 'add', path: `${list}/${to.children.length + n}`, value: { ...widget, props: { ...widget.props, at: place } } };
    });
    this.exec([...leaving.map((n): EditCommand => ({ op: 'remove', path: `${this.pagePath()}/children/${n}` })), ...arriving], `${list}/${to.children.length + moving.length - 1}`);
    this.open(to.id);
  }

  // ── Again ────────────────────────────────────────────────────

  private readonly copied = inject(CopiedWidgets);
  readonly canPaste = computed(() => this.copied.all().length > 0);

  copy(): void { if (this.chosen().length) this.copied.all.set(this.chosen()); }
  duplicate(): boolean { return this.add(this.again(this.chosen())); }
  /** What was copied, here or on another dashboard. */
  paste(): boolean { return this.add(this.again(this.copied.all())); }

  /** The same widgets anew; what narrowed them stays as far as it is on this page. */
  private again(widgets: readonly BoardWidget[]): BoardWidget[] {
    const ids = new Map(widgets.map(({ id }) => [id, newId()]));
    const [filters, here] = [new Set(this.filters().map(({ id }) => id)), new Set(this.page()?.children.map(({ id }) => id))];
    return widgets.map(({ id, props }): BoardWidget => ({
      id: ids.get(id) ?? newId(), type: 'widget',
      props: {
        ...props, variable: null,
        bindings: props.bindings.flatMap((one): Binding[] => {
          if (one.source === 'builtin' || (one.source === 'parameter' && filters.has(one.name))) return [one];
          const teller = one.source === 'variable' ? ids.get(one.name) ?? (here.has(one.name) ? one.name : null) : null;
          return teller ? [{ ...one, name: teller }] : [];
        }),
      },
    }));
  }

  // ── What it is called ────────────────────────────────────────

  private mine(): 'name' | 'name_ar' { return this.lang.current() === 'ar' ? 'name_ar' : 'name'; }

  /** Another name for one that is still called after what it showed. */
  private renamed(before: WidgetProps, after: WidgetProps): Partial<WidgetProps> {
    const key = this.mine();
    return !before[key] || before[key] === this.calledAfter(before) ? { [key]: this.calledAfter(after) } : {};
  }

  /** What a widget is called until somebody names it. */
  calledAfter({ kind, config, view, query }: WidgetProps): string {
    const is = kindOf(kind);
    const { data } = config;
    if (is?.shows === 'rows') return this.sources.rowsName(view ?? query ?? '');
    if (is?.shows === 'metrics') return this.sources.metricName(config.metric_ref ?? '') || (is.type === 'scorecard' ? this.lang.translate(`dashboardDesigner.kinds.${is.type}`) : '');
    if (!data) return '';
    const what = this.told(is, data);
    return what && data.group ? this.lang.translate('dashboardDesigner.by', { what, field: this.labelOf(data.group.field) }) : what;
  }

  /** What its numbers say, in words: "Number of Deals", "Total Worth and Average Margin". */
  private told(is: WidgetKind | null, { source, measures }: Numbers): string {
    const label = (field?: string): string => this.labelOf(field);
    if (is?.fixed || measures.some(({ aggregation }) => aggregation === 'corr')) {
      return this.format.list([...new Set(measures.flatMap(({ field, paired_field }) => [field, paired_field]))].filter(field => !!field).map(field => label(field)));
    }
    return this.format.list(measures.filter(({ aggregation, field }) => aggregation === 'count' || field).map(({ aggregation, field, paired_field, label: named }) => named
      || (aggregation === 'count' ? this.lang.translate('dashboardDesigner.numberOf', { type: this.sources.typeName(source) }) : this.words.measure(aggregation, label(field), label(paired_field)))));
  }

  /** What a part goes by: its own name, else what kind of thing it is. */
  readonly nameOf = (node: CanvasNode): string => {
    const props = node['props'] as Partial<WidgetProps> | undefined;
    const own = props ? this.nameIn(props) : '';
    if (own) return own;
    if (node['type'] === 'widget') return this.kindName(String(props?.kind));
    return this.lang.translate(node['type'] === 'page' ? 'dashboardDesigner.page' : 'dashboardDesigner.dashboard');
  };

  /** Its name in the reader's language: of a page, a filter or a dashboard. */
  nameIn(data: object): string { return nameIn(data, this.lang.current()); }
  say(key: string, args?: Record<string, string | number>): string { return this.lang.translate(`dashboardDesigner.${key}`, args); }
  /** A filter's own name; until it has one, what it asks for. */
  filterName(filter: BoardFilter): string { return this.nameIn(filter) || this.say(`filterKinds.${filter.kind}`); }

  kindName(type: string): string { return this.lang.translate(`dashboardDesigner.kinds.${kindOf(type)?.type ?? 'unknown'}`); }

  /** The widgets of a page in the order they are read. */
  inOrder(page: BoardPage | null): BoardWidget[] { return [...page?.children ?? []].sort((a, b) => inOrder(a.props.at, b.props.at)); }
}
