import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe, UnsavedWork, compareText, newId } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import {
  CanvasComponent, type CanvasNode, type DesignCheck, DesignChecksComponent, type DesignDevice, DesignerComponent, type EditCommand, PartDirective, type PartField, PartSettingsComponent, PartsComponent,
  type PlacedNode, type Tool, ToolListComponent, designError,
} from '@attome/xrm/canvas';
import { AdminService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import {
  PORTAL_PATHS, PAGE_ROWS, PageContext, PageDataService, type PageDoc, type PageNode, PageNodeComponent, type PageNodeType, PageRuntimeComponent, type PageType, LIST_ROWS,
} from '@attome/xrm/core/page-runtime';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';
import { ModelService } from '@attome/xrm/model';

import {
  LONGEST, type PartChange, changedPart, checkPage, eventsOf, fits, isOnPortal, nameFrom, newPage, newPart, ownName, partsOf, sourceOf, sourcesOf, toDesign,
  triggerOf, wholePage, wordsOf,
} from './page-doc';
import { PageSources } from './page-sources';
import { PageDoesComponent } from './part-does.component';
import { PageOwnComponent } from './part-own.component';
import { type LinkHere, PageSourceComponent } from './part-source.component';
import { PageWhoComponent } from './part-who.component';

/** The picture of each kind of part. */
const ICONS: Readonly<Record<PageNodeType, string>> = {
  container: 'las la-square', tabs: 'las la-folder', text: 'las la-align-left', button: 'las la-hand-pointer', list: 'las la-list', metric: 'las la-hashtag', chart: 'las la-chart-bar',
  kanban: 'las la-columns', map: 'las la-map-marker', timeline: 'las la-history', form: 'las la-id-card', custom: 'las la-puzzle-piece',
};
/** What shows records, in the order it is offered. */
const RECORD_PARTS: readonly PageNodeType[] = ['list', 'metric', 'chart', 'kanban', 'map', 'timeline'];
/** The parts of a web portal's shop, with the word for each. */
const SHOP_PARTS: Readonly<Record<string, string>> = {
  'store.product_grid': 'products', 'store.product_detail': 'product', 'store.cart': 'basket', 'store.checkout': 'checkout', 'store.order_status': 'orders',
};
/** What a page can be made for. */
const USES: readonly PageType[] = ['custom', 'record', 'portal'];
/** How the last part of a page's address in a web portal is written. */
const ADDRESS = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEVICES: readonly DesignDevice[] = ['desktop', 'tablet', 'phone'];
/** Record types whose form leads to a page of their own (its Customer 360 panel). */
const LEAD_TO_A_PAGE: ReadonlySet<string> = new Set(['account', 'contact']);

/**
 * T2-T3 — the page designer, at `/xrm/admin/pages/:id/design` (`new` starts
 * one): a page as its people see it, with the records it really shows. What
 * can be added is on the left; the settings of the chosen part on the right:
 * what it shows, what it does and who sees it, all by name; with nothing
 * chosen, the page's own titles and what it is for. The preview shows it to
 * a role, on a screen size and in a language, and starts nothing.
 *
 * Save writes the draft (`POST /api/v1/admin/model/page/{id}/commands`)
 * against its content hash; Publish saves first.
 */
@Component({
  selector: 'xrm-page-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CanvasComponent, DesignChecksComponent, DesignerComponent, MessageComponent, PageDoesComponent, PageHeaderComponent, PageNodeComponent, PageOwnComponent, PageRuntimeComponent, PageSourceComponent,
    PageWhoComponent, PartDirective, PartSettingsComponent, PartsComponent, RecordPickerComponent, RouterLink, ToolListComponent, TranslatePipe, TypePickerComponent,
  ],
  providers: [PageContext, PageSources],
  templateUrl: './page-designer.component.html',
  styleUrl: './page-designer.component.css',
})
export class PageDesignerComponent {
  private readonly model = inject(ModelService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly records = inject(RecordNames);
  private readonly admin = inject(AdminService);
  private readonly entities = inject(EntityService);
  private readonly data = inject(PageDataService);
  private readonly location = inject(Location);
  private readonly format = inject(LocalFormat);
  private readonly ctx = inject(PageContext);
  protected readonly sources = inject(PageSources);

  /** The page (route parameter); `new` starts one. */
  readonly id = input.required<string>();
  /** What a new page is for, and the record type it is about (`new/design?use=record&entity=<id>`). */
  readonly use = input<string | undefined>(undefined);
  readonly entity = input<string | undefined>(undefined);

  protected readonly canvas = viewChild(CanvasComponent);
  protected readonly preview = signal<boolean | null>(false);
  protected readonly devices = DEVICES;
  protected readonly device = signal<DesignDevice>('desktop');
  protected readonly language = signal<'en' | 'ar' | null>(this.lang.current() === 'ar' ? 'ar' : 'en');
  protected readonly inWords = computed<'en' | 'ar'>(() => this.language() ?? 'en');
  protected readonly fits = fits;
  protected readonly longest = LONGEST;

  /** The page's own id; a new one has it from the start. */
  protected readonly objectId = signal('');
  readonly initial = signal<PageDoc | null>(null);
  readonly current = signal<PageDoc | null>(null);
  /** What the server has to be told first: sections written without a list of parts. */
  private filled: EditCommand[] = [];
  private readonly hash = signal('');
  protected readonly stored = computed(() => !!this.hash());
  private readonly savedName = signal('');
  /** Whether its name may be changed: one that came with an app keeps its own. */
  protected readonly own = signal(true);
  protected readonly state = signal<string | null>(null);
  protected readonly version = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly missing = signal(false);

  // ── The page itself ──────────────────────────────────────────

  protected readonly texts = (['title_en', 'title_ar', 'description_en', 'description_ar'] as const).map(key => ({ key, long: key.startsWith('description'), language: key.slice(-2) }));
  protected readonly onPortal = computed(() => isOnPortal(this.current() ?? {}));
  protected readonly uses = computed(() => { const use = this.current()?.page_type; return !use || USES.includes(use) ? USES : [use, ...USES]; });

  private written(key: 'title' | 'description', language: 'en' | 'ar'): string {
    const doc = this.current() ?? undefined;
    return wordsOf(doc, key, language) || wordsOf(doc, key, language === 'en' ? 'ar' : 'en');
  }

  protected readonly heading = computed(() => this.names.shipped(this.written('title', this.lang.current() === 'ar' ? 'ar' : 'en')) || this.lang.translate('pageDesigner.newPage'));
  protected readonly title = computed(() => this.written('title', this.inWords()) || this.lang.translate('pageRuntime.page'));
  protected readonly lead = computed(() => this.written('description', this.inWords()));

  protected write(key: string, event: Event): void {
    this.canvas()?.exec({ op: 'set', path: `/${key}`, value: (event.target as HTMLInputElement).value }, undefined, true);
  }

  protected endTyping(): void { this.canvas()?.stack().endTyping(); }

  /** Another use: what belongs only to the one before goes with it, in one step. */
  protected become(use: PageType): void {
    const doc = this.current();
    if (!doc || doc.page_type === use) return;
    const gone = (['entity', 'default', 'audience'] as const).filter(key => key in doc && (key === 'audience' || use !== 'record'));
    this.canvas()?.exec([
      { op: 'set', path: '/page_type', value: use },
      ...gone.map((key): EditCommand => ({ op: 'remove', path: `/${key}` })),
      ...(use === 'portal' ? [{ op: 'set', path: '/audience', value: 'portal' } as const] : []),
    ]);
  }

  /** Sets a member of the page, or takes it out. */
  protected put(key: 'entity' | 'default' | 'audience', value: string | boolean | null): void {
    const doc = this.current();
    if (!doc || (doc[key] ?? null) === (value || null)) return;
    this.canvas()?.exec(value ? { op: 'set', path: `/${key}`, value } : { op: 'remove', path: `/${key}` });
  }

  /** Who can be given the page: one in the app is always for the people who work there. */
  protected readonly audiences = computed(() => {
    const { page_type: use, audience } = this.current() ?? {};
    if (use === 'portal') return ['portal', 'public'] as const;
    return use === 'record' || audience ? ['internal', 'portal', 'public'] as const : [];
  });
  /** Whether a record of its type can open with this page. */
  protected readonly canBeDefault = computed(() => this.current()?.default === true || LEAD_TO_A_PAGE.has(this.entityName() ?? ''));

  /** Where the published page opens; none for one on a web portal, which has as many addresses as there are portals. */
  protected readonly opens = computed(() => {
    if (this.onPortal() || !this.live()) return null;
    const [entity, record] = [this.entityName(), this.example()];
    if (this.current()?.page_type === 'record') return entity && record ? { path: `/xrm/pages/${this.objectId()}`, query: { entity, record } } : null;
    return { path: `/xrm/pages/${this.objectId()}`, query: {} };
  });
  /** Whether people can open it: some version of it is published. */
  private readonly live = computed(() => this.state() === 'published' || !!this.sources.pages.all()?.find(page => page.id === this.objectId())?.published);

  /** What a page on a web portal has beside its parts (`root.props`), in words. */
  protected readonly more = computed(() => {
    const props = this.current()?.root.props;
    const [create, reply] = [props?.['create'] as { entity?: string } | undefined, props?.['reply']];
    return [
      ...(create?.entity ? [this.lang.translate('pageDesigner.hasCreate', { type: this.names.label(create.entity) })] : []),
      ...(reply ? [this.lang.translate('pageDesigner.hasReply')] : []),
    ];
  });

  // ── Its name ─────────────────────────────────────────────────

  /** What somebody typed; until then a new page is called after its title. */
  private readonly typedName = signal<string | null>(null);
  protected readonly name = computed(() => this.typedName() ?? (this.savedName()
    || nameFrom(this.written('title', 'en'), new Set([...(this.sources.pages.all() ?? []).map(page => page.name), ...(this.onPortal() ? PORTAL_PATHS : [])]))));
  protected readonly nameFault = computed(() => {
    if (!this.onPortal() || !this.own()) return '';
    return !ADDRESS.test(this.name()) ? this.lang.translate('pageDesigner.badName') : PORTAL_PATHS.has(this.name()) ? this.lang.translate('pageDesigner.nameKept') : '';
  });

  protected rename(event: Event): void { this.typedName.set((event.target as HTMLInputElement).value.trim()); }

  // ── The record type of a record page ─────────────────────────

  private readonly typeId = computed(() => { const doc = this.current(); return (doc?.page_type === 'record' && doc.entity) || null; });
  private readonly type = answerTo(() => this.typeId(), id => this.admin.getEntity(id));
  protected readonly entityName = computed(() => (this.typeId() ? this.type.value()?.logicalname ?? null : null));
  protected readonly links = computed<readonly LinkHere[] | null>(() => {
    const type = this.typeId() ? this.type.value() : null;
    return type?.referenced_by.map(link => ({ entity: link.entity, field: link.attribute, label: link.attribute_name || link.attribute })) ?? null;
  });
  private readonly newest = answerTo(() => this.entityName(), entity => this.entities.list(entity, { limit: 1, sorts: [{ field: 'modified_at', dir: 'desc' }] }));
  /** The record the page is drawn with: the one that changed last, until somebody takes another. */
  protected readonly example = linkedSignal<string | null>(() => this.newest.value()?.data.at(0)?.id ?? null);
  protected readonly noRecords = computed(() => !!this.entityName() && this.newest.value()?.data.length === 0);
  protected readonly exampleName = computed(() => { const entity = this.entityName(); return (entity && this.example() && this.records.record(entity, this.example())) || ''; });
  private readonly entry = answerTo(
    () => { const [entity, id] = [this.entityName(), this.example()]; return entity && id ? { entity, id } : null; },
    ({ entity, id }) => this.data.record(entity, id));

  // ── What can be added ────────────────────────────────────────

  protected readonly layoutTools = computed<Tool[]>(() => [
    this.tool('container'), this.tool('container', 'row', { props: { layout: 'row' } }, 'las la-columns'), this.tool('tabs'), this.tool('text'), this.tool('button'),
  ]);
  protected readonly recordTools = computed<Tool[]>(() => [
    ...(this.current()?.page_type === 'record' ? [this.tool('form', 'form', { binding: { record: 'current' } })] : []),
    ...RECORD_PARTS.map(type => this.tool(type)),
  ]);
  /** This deployment's own components; the parts of the shop on a web portal. */
  protected readonly ownTools = computed<Tool[]>(() => (this.onPortal()
    ? Object.entries(SHOP_PARTS).map(([component, word]) => this.ownTool(component, this.lang.translate(`pageDesigner.shop.${word}`), 'las la-shopping-cart'))
    : (this.sources.choices.component() ?? []).map(({ value, label }) => this.ownTool(value, label, ICONS.custom))));

  /** Everything that can be added, by what it is for. */
  protected readonly palette = computed(() => [
    { key: 'layout', tools: this.layoutTools() },
    { key: 'records', tools: this.recordTools() },
    { key: this.onPortal() ? 'shop' : 'own', tools: this.ownTools() },
  ].filter(({ tools }) => tools.length));

  private tool(type: PageNodeType, key: string = type, more: Partial<PageNode> = {}, icon = ICONS[type]): Tool {
    return { key, icon, label: this.lang.translate(`pageDesigner.types.${key}`), note: this.lang.translate(`pageDesigner.notes.${key}`), ...this.making(type, more) };
  }
  private ownTool(component: string, label: string, icon: string): Tool { return { key: component, label, icon, ...this.making('custom', { component }) }; }

  private making(type: PageNodeType, more: Partial<PageNode>): Pick<Tool, 'make' | 'add'> {
    const make = (): CanvasNode => {
      const doc = this.current();
      return (doc ? newPart(doc, type, more) : { type }) as unknown as CanvasNode;
    };
    return { make, add: () => this.place(make()) };
  }

  /** Into the open tab when tabs are chosen; else where the canvas finds room. */
  private place(part: CanvasNode): boolean {
    const canvas = this.canvas();
    const focus = canvas?.focus();
    if (!canvas) return false;
    if (focus && (focus.node as unknown as PageNode).type === 'tabs' && part['type'] !== 'container') {
      const tab = canvas.childrenOf(focus.path)[this.openTab(focus.node as unknown as PageNode)];
      if (tab?.container) {
        const path = `${tab.path}/children/${canvas.childrenOf(tab.path).length}`;
        return canvas.exec({ op: 'add', path, value: part }, path);
      }
    }
    return canvas.insert(part);
  }

  protected onChanged(doc: unknown): void {
    this.current.set(doc as PageDoc);
    this.notice.set(null);
  }

  // ── Drawing it ───────────────────────────────────────────────

  /** Which tab of each tabs part shows, by the part's id. */
  private readonly openTabs = signal<Readonly<Record<string, number>>>({});
  protected openTab(tabs: PageNode): number { return Math.min(this.openTabs()[tabs.id] ?? 0, (tabs.children?.length ?? 1) - 1); }
  protected peek(tabs: PageNode, at: number): void { this.openTabs.update(all => ({ ...all, [tabs.id]: at })); }
  protected chooseTab(part: PlacedNode, at: number, event: Event): void {
    event.stopPropagation();
    this.canvas()?.select(`${part.path}/children/${at}`);
  }

  protected addTab(part: PlacedNode, event: Event): void {
    event.stopPropagation();
    const doc = this.current();
    const path = `${part.path}/children/${this.canvas()?.childrenOf(part.path).length ?? 0}`;
    if (doc) this.canvas()?.exec({ op: 'add', path, value: newPart(doc, 'container') }, path);
  }

  /** Opens the tabs around what was chosen. */
  protected follow(paths: string[]): void {
    const steps = paths.at(-1)?.split('/children/').slice(1).map(Number) ?? [];
    let node: PageNode | undefined = this.current()?.root;
    for (const at of steps) {
      if (node?.type === 'tabs') this.peek(node, at);
      node = node?.children?.[at];
    }
  }

  /** A part's own name, in the language the page is drawn in. */
  protected called(node: PageNode): string { return ownName(node, this.inWords()); }

  /** Whom a part is kept for, in words; nothing for one that everybody sees. */
  protected onlyFor(node: PageNode): string {
    const { roles, devices, when } = node.props?.visible ?? {};
    const say = (key: string, args?: Record<string, string>): string => this.lang.translate(`pageDesigner.only.${key}`, args);
    return [
      ...(roles?.length ? [say('roles', { roles: this.format.list(roles.map(role => this.names.shipped(role)), true) })] : []),
      ...(devices?.length ? [say('screens', { screens: this.format.list(devices.map(device => this.lang.translate(`canvas.device.${device}`)), true) })] : []),
      ...(when ? [say('when')] : []),
    ].join(' · ');
  }

  protected isTab(part: PlacedNode): boolean { return (this.canvas()?.parentOf(part)?.node as unknown as PageNode | undefined)?.type === 'tabs'; }

  /** Figures always stand side by side; other parts when their section says so. */
  protected arrangement(node: PageNode): string {
    const parts = node.children ?? [];
    return parts.length > 1 && parts.every(part => part.type === 'metric') ? 'figures' : node.props?.layout === 'row' ? 'pd-side' : 'pd-stack';
  }

  protected iconOf(node: PageNode): string { return this.shopWord(node) ? 'las la-shopping-cart' : ICONS[node.type]; }
  private shopWord(node: PageNode): string { return node.type === 'custom' ? SHOP_PARTS[node.component ?? ''] ?? '' : ''; }

  /** Why a part cannot be drawn yet; nothing for one that can. */
  protected lacks(node: PageNode): string {
    const say = (key: string): string => this.lang.translate(`pageDesigner.lacks.${key}`);
    if (sourcesOf(node.type).length) return sourceOf(node.binding) ? '' : say('source');
    if (node.type === 'text') return ownName(node, this.inWords()) ? '' : say('text');
    if (node.type === 'form') return this.current()?.page_type === 'record' ? '' : say('record');
    if (node.type !== 'custom') return '';
    return this.shopWord(node) ? say('shop') : node.component ? '' : say('component');
  }

  /** What a part is called: by whoever made the page, else after what it shows, else after what it is. */
  protected readonly nameOf = (node: CanvasNode | PageNode): string => {
    const part = node as unknown as PageNode;
    if (part.id && part.id === this.current()?.root.id) return this.heading();
    const source = sourceOf(part.binding);
    const word = this.shopWord(part);
    return ownName(part, this.lang.current() === 'ar' ? 'ar' : 'en').split('\n')[0].slice(0, 80)
      || (source && this.sources.titleFor(source.kind, source.key)) || (word && this.lang.translate(`pageDesigner.shop.${word}`))
      || (part.component && this.sources.nameOf('component', part.component)) || this.lang.translate(`pageDesigner.types.${part.type}`);
  };

  // ── The chosen part ──────────────────────────────────────────

  protected readonly part = computed(() => (this.canvas()?.focus()?.node as unknown as PageNode | undefined) ?? null);
  protected readonly partFields = computed<PartField[]>(() => {
    const part = this.part();
    if (!part) return [];
    const say = (key: string, args?: Record<string, string | number>): string => this.lang.translate(`pageDesigner.${key}`, args);
    const inBoth = (key: string, word: string, kind?: 'long'): PartField[] => (['en', 'ar'] as const).map(language => ({ key: `${key}_${language}`, label: say(`${word}_${language}`), ...(kind ? { kind } : {}) }));
    const choice = (key: string, values: readonly string[]): PartField => ({ key, kind: 'choice', label: say(key), choices: values.map(value => ({ value, label: say(`${key}s.${value}`) })) });
    switch (part.type) {
      case 'button': return [...inBoth('label', 'label'), { key: 'primary', kind: 'switch', label: say('primary') }];
      case 'text': return [...inBoth('title', 'title'), ...inBoth('text', 'text', 'long')];
      case 'container': return [...inBoth('title', 'title'), ...(this.arrangement(part) === 'figures' ? [] : [choice('layout', ['column', 'row'])])];
      case 'chart': return [...inBoth('title', 'title'), choice('chart', ['bar', 'line', 'area', 'donut'])];
      case 'list': case 'timeline': return [
        ...inBoth('title', 'title'),
        ...(eventsOf(part).main && eventsOf(part).main?.do !== 'navigate' ? inBoth('label', 'label') : []),
        { key: 'rows', kind: 'number', label: say('rows'), hint: say('rowsHint', { usual: LIST_ROWS, most: PAGE_ROWS }), min: 1, max: PAGE_ROWS },
      ];
      default: return inBoth('title', 'title');
    }
  });
  protected readonly hasSource = computed(() => { const part = this.part(); return !!part && (sourcesOf(part.type).length > 0 || (part.type === 'form' && this.current()?.page_type === 'record')); });
  protected readonly hasTrigger = computed(() => { const part = this.part(); return !!part && (!!triggerOf(part.type) || !!part.events?.length); });
  /** The record type of the chosen part's rows, where that is known. */
  protected readonly rowType = computed(() => {
    const source = sourceOf(this.part()?.binding);
    return source?.kind === 'entity' ? source.key : source?.kind === 'view' ? this.sources.typeOfView(source.key) : null;
  });
  protected readonly shopLabels = computed(() => Object.fromEntries(['search', 'detail_page', 'product_id'].map(key => [key, this.lang.translate(`pageDesigner.shop.told.${key}`)])));

  protected change({ typing, ...change }: PartChange): void {
    const focus = this.canvas()?.focus();
    if (focus) this.canvas()?.exec({ op: 'set', path: focus.path, value: changedPart(focus.node as unknown as PageNode, change) }, undefined, typing);
  }

  // ── Preview ──────────────────────────────────────────────────

  protected readonly seeAs = signal('');
  protected readonly roles = computed(() => (this.sources.roles.all() ?? []).map(({ name }) => ({ value: name, label: this.names.shipped(name) }))
    .sort((a, b) => compareText(a.label, b.label, this.lang.intlLocale())));
  protected readonly previewRoles = computed(() => (this.seeAs() ? [this.seeAs()] : null));

  // ── What is left to look at ──────────────────────────────────

  protected readonly checks = computed(() => {
    const doc = this.current();
    return doc ? checkPage(doc, (what, key) => this.sources.found(what, key), this.links()) : [];
  });
  protected readonly left = computed(() => this.checks().map(({ key, level, node, path, count = 0 }): DesignCheck => ({
    key, level, words: this.lang.translate(`pageDesigner.check.${key}`, { name: node ? this.nameOf(node) : '', count, n: this.format.number(count) }),
    ...(path ? { show: () => this.canvas()?.select(path) } : {}),
  })));

  // ── Saving ───────────────────────────────────────────────────

  private readonly changed = computed(() => (this.canvas()?.stack().dirty() ?? false) || (this.typedName() !== null && this.typedName() !== this.savedName()));
  protected readonly dirty = computed(() => this.changed() || !this.hash());

  constructor() {
    const { ctx } = this;
    ctx.designing.set(true);
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      const id = this.id();
      untracked(() => this.load(id));
    });
    // Its parts are drawn with a real record, for the chosen screen and language.
    effect(() => ctx.arabic.set(this.language() === 'ar'));
    effect(() => ctx.device.set(this.device()));
    effect(() => ctx.entity.set(this.entityName()));
    effect(() => ctx.recordId.set(this.example()));
    effect(() => ctx.entry.set(this.entry.value()));
    effect(() => {
      const entity = this.entityName();
      this.lang.current();
      untracked(() => { ctx.learn(entity); ctx.learnAgain(); });
    });
    // Everything the page names, by its real name.
    effect(() => {
      const doc = this.current();
      if (!doc) return;
      const parts = partsOf(doc).map(({ node }) => node);
      const onPortal = isOnPortal(doc);
      untracked(() => {
        for (const { binding, component, events } of parts) {
          const source = sourceOf(binding);
          if (source) this.sources.need(source.kind);
          if (component && !component.includes('.')) this.sources.need('component');
          events?.forEach(event => this.sources.need(event.do));
        }
        if (!onPortal) this.sources.need('component');
        this.sources.need('navigate');
        this.sources.roles.need();
      });
    });
  }

  save(then?: () => void): void {
    const doc = this.current();
    const stack = this.canvas()?.stack();
    if (!doc || !stack || this.busy() || !this.right()) return;
    const isNew = !this.hash();
    const name = this.name();
    const named = isNew || (this.own() && name !== this.savedName());
    const pending = stack.pending();
    const commands = isNew ? wholePage(doc) : [...this.filled, ...pending];
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.model.saveDraft('page', this.objectId(), this.hash(), named ? name : null, commands).subscribe({
      next: saved => {
        stack.saved(pending.length);
        this.filled = [];
        this.hash.set(saved.content_hash);
        this.version.set(saved.version_no);
        if (named) this.savedName.set(name);
        this.typedName.set(null);
        this.state.set('draft');
        this.busy.set(false);
        // A reload opens the page that was just made, not another new one.
        if (isNew) this.location.replaceState(`/xrm/admin/pages/${this.objectId()}/design`);
        then?.();
      },
      error: (e: ApiError) => this.failed(e, named),
    });
  }

  publish(): void {
    if (!this.right()) return;
    if (this.dirty()) this.save(() => this.publishSaved());
    else this.publishSaved();
  }

  /** Whether the server would take the page; else the first fault is shown. */
  private right(): boolean {
    const broken = this.checks().find(check => check.level === 'error');
    if (!broken && !this.nameFault()) return true;
    this.error.set(this.lang.translate('canvas.fixFirst'));
    this.canvas()?.select(broken?.path ?? null);
    return false;
  }

  private publishSaved(): void {
    this.busy.set(true);
    this.error.set(null);
    this.model.publish('page', this.objectId()).subscribe({
      next: done => {
        this.busy.set(false);
        this.version.set(done.version_no);
        this.state.set('published');
        this.notice.set(this.lang.translate(this.onPortal() ? 'pageDesigner.publishedPortal' : 'pageDesigner.published'));
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  private failed(e: ApiError, named = false): void {
    this.busy.set(false);
    this.error.set(designError(this.lang, e, named));
  }

  // ── Opening ──────────────────────────────────────────────────

  protected load(id: string): void {
    this.error.set(null);
    this.notice.set(null);
    this.missing.set(false);
    this.initial.set(null);
    this.typedName.set(null);
    this.openTabs.set({});
    if (id === 'new') {
      const use = USES.find(one => one === this.use()) ?? 'custom';
      this.objectId.set(newId());
      this.hash.set('');
      this.version.set(null);
      this.state.set('draft');
      this.own.set(true);
      this.start(newPage(use, this.entity() ?? null), '');
      return;
    }
    this.objectId.set(id);
    this.model.object('page', id).subscribe({
      next: page => {
        this.hash.set(page.content_hash);
        this.version.set(page.version_no);
        this.state.set(page.state);
        this.own.set((page.owner_layer ?? 'customer') === 'customer');
        this.start(page.doc as PageDoc, page.name);
      },
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }

  private start(page: PageDoc, name: string): void {
    const { doc, filled } = toDesign(page);
    this.filled = filled;
    this.savedName.set(name);
    this.initial.set(doc);
    this.current.set(doc);
  }
}
