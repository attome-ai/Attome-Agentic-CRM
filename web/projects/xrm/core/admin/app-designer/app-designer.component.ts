import { Location, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe, UnsavedWork, newId } from '@attome/base';
import { ComboComponent, type ComboOption, MessageComponent } from '@attome/base/ui';
import {
  CanvasComponent, type CanvasNode, type DesignCheck, DesignChecksComponent, DesignerComponent, PartDirective, type PartField, PartSettingsComponent, PartsComponent, type Tool, ToolListComponent, designError,
} from '@attome/xrm/canvas';
import { AppContextService, BusinessRulesService, HOME_ROUTE, MY_WORK_ROUTE, MenuService, menuLabel } from '@attome/xrm/core/admin/data';
import { IconPickerComponent } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { ModelService } from '@attome/xrm/model';

import {
  type AppCheck, type AppDoc, type AppNode, type Found, type Navigation, type Start, type Target, checkApp, commandsOf, entriesOf, fits, fromDesign, groupNode, itemNode,
  rolesOf, seenBy, startsOf, textOf, toDesign,
} from './app-doc';
import { AppThings, OPENS, type Opens, type Thing } from './app-things';

/** The icon of an app that has none. */
export const APP_ICON = 'las la-th-large';
/** How far back the opens of an entry are counted. */
const DAYS = 30;

/**
 * A21-T3 — the app designer, at `/xrm/admin/apps/:id/design` (`new` starts
 * one): an app's menu as its people see it. What it can lead to is on the
 * left, by its real name: pages, lists, new records, dashboards, reports and
 * addresses. The settings of the chosen group or entry are on the right, with
 * who sees it; with nothing chosen, the app's own name and icon and where
 * each role starts. The preview shows the menu to a role.
 *
 * Save writes the draft (`POST /api/v1/admin/model/navigation/{id}/commands`)
 * against its content hash; Publish saves first, and offers the app to
 * everybody who sees something in it.
 */
@Component({
  selector: 'xrm-app-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CanvasComponent, ComboComponent, DesignChecksComponent, DesignerComponent, IconPickerComponent, MessageComponent, NgTemplateOutlet, PartDirective, PartSettingsComponent, PartsComponent,
    RouterLink, ToolListComponent, TranslatePipe,
  ],
  providers: [AppThings],
  templateUrl: './app-designer.component.html',
  styleUrl: './app-designer.component.css',
})
export class AppDesignerComponent {
  private readonly model = inject(ModelService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(EntityNames);
  private readonly menu = inject(MenuService);
  private readonly apps = inject(AppContextService);
  private readonly location = inject(Location);
  protected readonly things = inject(AppThings);

  /** The app (route parameter); `new` starts one. */
  readonly id = input.required<string>();

  protected readonly canvas = viewChild(CanvasComponent);
  protected readonly preview = signal<boolean | null>(false);
  protected readonly kinds: readonly Opens[] = OPENS.filter(kind => kind !== 'link');
  protected readonly adding = signal<Opens>('page');
  protected readonly fits = fits;

  /** The app's own id; a new one has it from the start. */
  protected readonly objectId = signal('');
  readonly initial = signal<AppDoc | null>(null);
  readonly current = signal<AppDoc | null>(null);
  private readonly before = signal<Partial<Navigation>>({});
  private readonly hash = signal('');
  protected readonly stored = computed(() => !!this.hash());
  private readonly savedName = signal('');
  /** Whether its name may be changed: one that came with a pack keeps its own. */
  private readonly own = signal(true);
  protected readonly state = signal<string | null>(null);
  protected readonly version = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly missing = signal(false);

  // ── The app itself ───────────────────────────────────────────

  protected readonly heading = computed(() => menuLabel(this.written('name'), this.lang.current()).trim());
  protected readonly icon = computed(() => this.written('icon') || APP_ICON);
  protected readonly icons = computed(() => [...new Set([APP_ICON, this.icon(), ...this.menu.icons()])].sort());
  /** What stays above every app's own menu. */
  protected readonly everyday = computed(() => this.menu.work().filter(({ route }) => route === HOME_ROUTE || route === MY_WORK_ROUTE));

  protected written(key: 'name' | 'icon'): string {
    const value = this.current()?.root.props[key];
    return typeof value === 'string' ? value : '';
  }

  protected setApp(key: 'name' | 'icon', value: string): void { this.canvas()?.setProp('/root', key, value, key === 'name'); }

  /** What a group or an entry is called, as the menu says it. */
  protected readonly nameOf = (node: CanvasNode | AppNode): string => {
    const part = node as AppNode;
    return part.type === 'app' ? this.heading() : menuLabel(textOf(part, 'label'), this.lang.current()) || this.lang.translate('names.unnamed');
  };

  // ── What can be added ────────────────────────────────────────

  protected readonly ownTools = computed<Tool[]>(() => {
    const say = (key: string): string => this.lang.translate(`appDesigner.${key}`);
    return [
      { key: 'group', label: say('group'), icon: 'las la-folder', note: say('groupNote'), make: () => groupNode(say('newGroup')) },
      this.tool({ key: 'link', name: say('opens.link'), icon: 'las la-link', note: say('linkNote'), target: { kind: 'url', url: '' }, waiting: false }),
    ];
  });
  protected readonly tools = computed<Tool[] | null>(() => this.things.of(this.adding())?.map(thing => this.tool(thing)) ?? null);

  /** An entry for a thing. In a menu without groups it comes with one. */
  private tool({ key, name, icon, note, target }: Thing): Tool {
    const make = (): AppNode => itemNode(name, target);
    return {
      key, label: name, icon, note, make,
      add: () => {
        const canvas = this.canvas();
        if (!canvas) return false;
        const entry = make();
        const alone = groupNode(this.lang.translate('appDesigner.newGroup'), [entry]);
        return canvas.insert(entry) || canvas.exec({ op: 'add', path: '/root/children/0', value: alone }, '/root/children/0/children/0');
      },
    };
  }

  protected lookAt(event: Event): void { this.adding.set((event.target as HTMLSelectElement).value as Opens); }

  protected onChanged(doc: unknown): void {
    this.current.set(doc as AppDoc);
    this.notice.set(null);
  }

  // ── The chosen group or entry ────────────────────────────────

  protected readonly part = computed(() => (this.canvas()?.focus()?.node as AppNode | undefined) ?? null);
  protected readonly partFields = computed<PartField[]>(() => [{ key: 'label', label: this.lang.translate('appDesigner.label') }]);
  /** Another kind of thing somebody wants the chosen entry to open, before they said which. */
  private readonly wanted = signal<{ entry: string; opens: Opens } | null>(null);
  /** What the chosen entry opens. */
  protected readonly opened = computed(() => {
    const part = this.part();
    if (part?.type !== 'item') return null;
    const wanted = this.wanted();
    if (wanted?.entry === part.id) return { opens: wanted.opens, key: '', gone: false, waiting: false };
    const { opens, key, thing } = this.things.opened(targetOf(part));
    return { opens, key, gone: thing === null && !!key, waiting: !!thing?.waiting };
  });
  protected readonly choices = computed<ComboOption[]>(() => {
    const opens = this.opened()?.opens;
    return (opens && this.things.of(opens))?.map(({ key, name, note }) => ({ value: key, label: name, note })) ?? [];
  });
  /** The page beside the menu: the chosen entry's, else the first one's. */
  protected readonly pageName = computed(() => {
    const part = this.part();
    const doc = this.current();
    const entry = part?.type === 'item' ? part : doc && entriesOf(doc).at(0)?.item;
    return entry ? this.nameOf(entry) : '';
  });

  protected changeKind(event: Event): void {
    const opens = (event.target as HTMLSelectElement).value as Opens;
    const part = this.part();
    if (!part) return;
    this.wanted.set(opens === 'link' ? null : { entry: part.id, opens });
    if (opens === 'link') this.openWith({ kind: 'url', url: '' });
  }

  protected open(option: ComboOption | null): void {
    const opens = this.opened()?.opens;
    const thing = option && opens ? this.things.of(opens)?.find(one => one.key === option.value) : null;
    if (thing) this.openWith(thing.target);
  }

  protected setAddress(event: Event): void {
    const path = this.canvas()?.focus()?.path;
    if (path) this.canvas()?.setProp(path, 'url', (event.target as HTMLInputElement).value, true);
  }

  private openWith(target: Target): void {
    const focus = this.canvas()?.focus();
    if (!focus) return;
    const { target: _id, url: _url, ...kept } = (focus.node as AppNode).props;
    this.wanted.set(null);
    this.canvas()?.exec({ op: 'set', path: `${focus.path}/props`, value: { ...kept, ...target } });
  }

  // ── Roles: who sees an entry, and where they start ───────────

  /** Every role of this deployment, by name; null while they are read. */
  protected readonly roles = signal<readonly ComboOption[] | null>(null);
  protected readonly limits = computed(() => { const part = this.part(); return part ? rolesOf(part) : []; });
  protected readonly rolesLeft = computed(() => this.roles()?.filter(({ value }) => !this.limits().includes(value)) ?? []);
  protected readonly starts = computed<Start[]>(() => {
    const doc = this.current();
    const there = new Set(this.entries().map(({ id }) => id));
    return doc ? startsOf(doc).filter(({ item }) => there.has(item)) : [];
  });
  protected readonly rolesWithout = computed(() => this.roles()?.filter(({ value }) => !this.starts().some(({ role }) => role === value)) ?? []);
  protected readonly entries = computed(() => {
    const doc = this.current();
    return doc ? entriesOf(doc).map(({ group, item }) => ({ id: item.id, name: `${this.nameOf(group)} \u203a ${this.nameOf(item)}` })) : [];
  });

  protected roleName(id: string): string {
    return this.roles()?.find(({ value }) => value === id)?.label ?? this.lang.translate(this.roles() ? 'names.record' : 'ui.loading');
  }

  protected limit(role: string, only: boolean): void {
    const path = this.canvas()?.focus()?.path;
    const others = this.limits().filter(one => one !== role);
    if (path) this.canvas()?.setProp(path, 'roles', only ? [...others, role] : others);
  }

  protected startOn(role: string, item: string | null): void {
    const others = this.starts().filter(one => one.role !== role);
    this.canvas()?.setProp('/root', 'starts', item ? [...others, { role, item }] : others);
  }

  /** What stands beside an entry in the drawing: it is gone, limited, or somebody's first page. */
  protected marksOf(node: AppNode): { icon: string; tone: string; says: string }[] {
    const [roles, starts] = [rolesOf(node), this.starts().filter(({ item }) => item === node.id)];
    const named = (ids: readonly string[]): string => this.format.list(ids.map(id => this.roleName(id)));
    return [
      ...(this.found(node) === 'gone' ? [{ icon: 'las la-exclamation-circle', tone: 'danger', says: this.lang.translate('appDesigner.isGone') }] : []),
      ...(roles.length ? [{ icon: 'las la-lock', tone: '', says: this.lang.translate('appDesigner.onlyFor', { roles: named(roles) }) }] : []),
      ...(starts.length ? [{ icon: 'las la-flag', tone: '', says: this.lang.translate('appDesigner.startFor', { roles: named(starts.map(({ role }) => role)) }) }] : []),
    ];
  }

  // ── Preview ──────────────────────────────────────────────────

  protected readonly seeAs = signal<string | null>(null);
  protected readonly seen = computed(() => {
    const doc = this.current();
    if (!doc) return null;
    const groups = seenBy(doc, this.seeAs());
    const items = groups.flatMap(group => group.items);
    const start = startsOf(doc).find(({ role }) => role === this.seeAs());
    return { groups, start: items.find(({ id }) => id === start?.item) ?? items.at(0) };
  });

  // ── What is left to fix, and how much an entry is used ───────

  private found(node: AppNode): Found {
    const { opens, thing } = this.things.opened(targetOf(node));
    if (opens === 'link' || thing === undefined) return 'unknown';
    return thing === null ? 'gone' : thing.waiting ? 'waiting' : 'there';
  }

  protected readonly checks = computed<AppCheck[]>(() => { const doc = this.current(); return doc ? checkApp(doc, node => this.found(node)) : []; });
  protected readonly left = computed(() => this.checks().map(({ key, level, name, path }): DesignCheck => ({
    key, level, words: this.lang.translate(`appDesigner.check.${key}`, { name }), ...(path ? { show: () => this.canvas()?.select(path) } : {}),
  })));

  /** How often each entry was opened, by `<group>/<entry>`; null for an app nobody uses yet. */
  private readonly opens = signal<ReadonlyMap<string, number> | null>(null);
  protected readonly used = computed(() => {
    const [opens, part, doc] = [this.opens(), this.part(), this.current()];
    const entry = part && doc && entriesOf(doc).find(({ item }) => item.id === part.id);
    if (!opens || !entry) return '';
    const count = opens.get(`${textOf(entry.group, 'label')}/${textOf(entry.item, 'label')}`) ?? 0;
    return this.lang.translate('appDesigner.used', { count, n: this.format.number(count), days: this.format.number(DAYS) });
  });

  // ── Saving ───────────────────────────────────────────────────

  private readonly changed = computed(() => this.canvas()?.stack().dirty() ?? false);
  protected readonly dirty = computed(() => this.changed() || !this.hash());

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      const id = this.id();
      untracked(() => this.load(id));
    });
    // The things the menu names, and those that are offered.
    effect(() => {
      const doc = this.current();
      const chosen = this.opened();
      const kinds = new Set<Opens>(chosen ? [this.adding(), chosen.opens] : [this.adding()]);
      const forms = !!doc && entriesOf(doc).some(({ item }) => item.props['kind'] === 'form');
      if (doc) entriesOf(doc).forEach(({ item }) => kinds.add(this.things.opened(targetOf(item)).opens));
      untracked(() => {
        kinds.forEach(kind => this.things.need(kind));
        if (forms) this.things.need('form');
      });
    });
    inject(BusinessRulesService).staffRoles().subscribe({
      next: roles => this.roles.set(roles.map(({ id, name }) => ({ value: id, label: this.names.shipped(name) }))),
      error: (e: ApiError) => {
        this.roles.set([]);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  save(then?: () => void): void {
    const doc = this.current();
    const stack = this.canvas()?.stack();
    if (!doc || this.busy() || !this.right()) return;
    const menu = fromDesign(doc, this.before().settings);
    const name = textOf(doc.root, 'name');
    const isNew = !this.hash();
    const named = isNew || (this.own() && name !== this.savedName());
    const count = stack?.pending().length ?? 0;
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.model.saveDraft('navigation', this.objectId(), this.hash(), named ? name : null, commandsOf(menu, this.before())).subscribe({
      next: saved => {
        stack?.saved(count);
        this.before.set(menu);
        this.hash.set(saved.content_hash);
        this.version.set(saved.version_no);
        if (named) this.savedName.set(name);
        this.state.set('draft');
        this.busy.set(false);
        // A reload opens the app that was just made, not another new one.
        if (isNew) this.location.replaceState(`/xrm/admin/apps/${this.objectId()}/design`);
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

  /** Whether the server would take the menu; else the first fault is shown. */
  private right(): boolean {
    const broken = this.checks().find(check => check.level === 'error');
    if (!broken) return true;
    this.error.set(this.lang.translate('canvas.fixFirst'));
    if (broken.path) this.canvas()?.select(broken.path);
    return false;
  }

  private publishSaved(): void {
    this.busy.set(true);
    this.error.set(null);
    this.model.publish('navigation', this.objectId()).subscribe({
      next: done => {
        this.busy.set(false);
        this.version.set(done.version_no);
        this.state.set('published');
        this.notice.set(this.lang.translate('appDesigner.published'));
        this.apps.changed();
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
    this.missing.set(false);
    this.initial.set(null);
    this.opens.set(null);
    if (id === 'new') {
      this.objectId.set(newId());
      this.hash.set('');
      this.version.set(null);
      this.state.set('draft');
      this.own.set(true);
      this.start({ groups: [{ label: this.lang.translate('appDesigner.newGroup'), items: [] }] }, '');
      return;
    }
    this.objectId.set(id);
    this.model.object('navigation', id).subscribe({
      next: app => {
        this.hash.set(app.content_hash);
        this.version.set(app.version_no);
        this.state.set(app.state);
        this.own.set((app.owner_layer ?? 'customer') === 'customer');
        this.start(app.doc as Navigation, app.name);
        this.model.menuUsage(id, DAYS).subscribe({
          next: found => this.opens.set(new Map(found.items.map(({ item, opens }) => [item, opens] as const))),
          // Then the page does not say how much it is used.
          error: () => undefined,
        });
      },
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }

  private start(menu: Navigation, name: string): void {
    const design = toDesign(menu, name);
    this.savedName.set(name);
    this.before.set(name ? menu : {});
    this.initial.set(design);
    this.current.set(design);
  }
}

function targetOf({ props }: AppNode): Target {
  return { kind: props['kind'] as Target['kind'], target: props['target'] as string | undefined, url: props['url'] as string | undefined };
}
