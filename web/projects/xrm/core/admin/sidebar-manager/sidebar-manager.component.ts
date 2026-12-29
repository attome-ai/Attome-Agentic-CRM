import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe, inRow } from '@attome/base';
import { AddressPipe, ComboComponent, type ComboOption, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import {
  AdminService, ChangesetContextService, MenuService, ModuleAdminService, type RuntimeModule, type SidebarAdminItem, type SidebarMutation, type SidebarPrivilege,
  menuIcon,
} from '@attome/xrm/core/admin/data';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { IconPickerComponent, isLockedLayer } from '@attome/xrm/core/generic/components';
import { ViewAdminService } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom, forkJoin } from 'rxjs';
import { type Destination, type MenuRow, type Opens, entriesIn, menuRows, placeBetween, readRoute, standsIn, writeRoute } from './menu-entries';

/** An entry as the panel edits it. */
interface Draft extends Destination {
  item: SidebarAdminItem | null;
  name: string;
  icon: string;
  parent: string | null;
  module: string | null;
  rights: readonly string[];
  shown: boolean;
  greyed: boolean;
}

/**
 * The menu, drawn as it stands beside every page. Entries of this deployment
 * can be added, moved (dragged, or up and down from their menu) and switched
 * off; the ones that came with an app only say where they lead and who sees
 * them.
 */
@Component({
  selector: 'xrm-sidebar-manager',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddressPipe, ComboComponent, IconPickerComponent, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent, RecordPickerComponent, RouterLink,
    TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './sidebar-manager.component.html',
  styles: `
    .row-list > li { padding-block: .375rem; }
    .row-list > li[draggable] { cursor: grab; }
    .row-list > li > i { inline-size: 1.25rem; color: var(--color-text-secondary); text-align: center; }
    .no-toggle { inline-size: var(--control-height-small); }
    .is-off { opacity: .65; }
    [data-over='before'] { box-shadow: inset 0 2px var(--color-accent); }
    [data-over='after'] { box-shadow: inset 0 -2px var(--color-accent); }
    [data-over='into'] { background: var(--color-accent-soft); }
    .top { align-items: end; }
  `,
})
export class SidebarManagerComponent {
  private readonly lang = inject(LangService);
  private readonly admin = inject(AdminService);
  private readonly moduleApi = inject(ModuleAdminService);
  private readonly viewApi = inject(ViewAdminService);
  private readonly names = inject(EntityNames);
  private readonly menu = inject(MenuService);
  private readonly changesets = inject(ChangesetContextService);

  readonly items = signal<readonly SidebarAdminItem[] | null>(null);
  readonly privileges = signal<readonly SidebarPrivilege[]>([]);
  readonly modules = signal<readonly RuntimeModule[]>([]);
  readonly error = signal<string | null>(null);
  readonly problem = signal<string | null>(null);

  readonly text = signal('');
  readonly all = signal(false);
  private readonly opened = signal<ReadonlySet<string>>(new Set());

  readonly draft = signal<Draft | null>(null);
  readonly panelProblem = signal<string | null>(null);
  readonly saving = signal(false);
  readonly views = signal<readonly { id: string; name: string }[]>([]);

  /** The entry that is carried, and where it would come down. */
  private lifted: SidebarAdminItem | null = null;
  readonly over = signal<{ id: string; where: 'before' | 'after' | 'into' } | null>(null);

  protected readonly kinds: readonly Opens[] = ['list', 'dashboard', 'address', 'group'];
  private readonly nameOf = (item: SidebarAdminItem): string => this.names.shipped(item.name);

  readonly rows = computed(() => menuRows(this.items() ?? [], { nameOf: this.nameOf, isOpen: id => this.opened().has(id), all: this.all(), text: this.text() }));
  readonly rights = computed<ComboOption[]>(() => this.privileges().map(({ id, name, key }) => ({ value: id, label: name || key, note: key })));
  /** The icons the menu already uses: every one of them can be drawn. */
  readonly icons = computed(() => [...new Set((this.items() ?? []).flatMap(item => (item.icon ? [menuIcon(item.icon, false)] : [])))].sort());
  readonly entryLocked = computed(() => {
    const item = this.draft()?.item;
    return !!item && this.locked(item);
  });
  readonly panelHeading = computed(() => {
    const item = this.draft()?.item;
    return item ? this.nameOf(item) : this.lang.translate('menuManager.add');
  });
  /** Where an entry can stand: every group, by the way to it, but not in itself. */
  readonly areas = computed(() => {
    const items = this.items() ?? [];
    const self = this.draft()?.item?.id;
    const areas: { id: string; label: string }[] = [];
    const walk = (parent: string | null, way: string): void => {
      for (const item of entriesIn(items, parent, this.nameOf)) {
        if (item.id === self || !item.is_active || (item.route && !items.some(other => other.parent_ref === item.id))) continue;
        const label = way ? `${way} \u203a ${this.nameOf(item)}` : this.nameOf(item);
        areas.push({ id: item.id, label });
        walk(item.id, label);
      }
    };
    walk(null, '');
    return areas;
  });

  constructor() { this.load(); }

  load(): void {
    this.error.set(null);
    forkJoin({
      items: this.admin.listSidebarAdmin(), privileges: this.admin.listSidebarPrivileges(), modules: this.moduleApi.getModuleConfiguration(),
    }).subscribe({
      next: ({ items, privileges, modules }) => {
        this.privileges.set(privileges);
        this.modules.set(modules.modules);
        this.items.set(items);
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** An entry that came with an app: the server refuses to change it here. */
  protected locked(item: SidebarAdminItem): boolean { return isLockedLayer(this.changesets, item.owner_layer); }
  protected iconOf(row: MenuRow): string { return menuIcon(row.item.icon, row.count > 0); }
  protected rightName(id: string): string {
    const right = this.privileges().find(one => one.id === id);
    return right?.name || right?.key || '';
  }
  protected rightNames(item: SidebarAdminItem): string {
    return this.lang.translate('menuManager.only', { rights: inRow(item.privilege_ids.map(id => this.rightName(id)), this.lang) });
  }
  protected moduleName(name: string): string { return this.lang.translate(`moduleName.${name}`); }
  protected without(rights: readonly string[], id: string): string[] { return rights.filter(one => one !== id); }

  protected toggle(id: string): void {
    this.opened.update(opened => {
      const next = new Set(opened);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  // ── the panel ──────────────────────────────────────────────────────────
  add(parent: string | null): void {
    this.show({
      ...readRoute(null), opens: 'list', item: null, name: '', icon: this.icons().includes('las la-list') ? 'las la-list' : this.icons()[0] ?? 'las la-list',
      parent, module: null, rights: [], shown: true, greyed: false,
    });
  }

  edit(item: SidebarAdminItem): void {
    this.show({
      ...readRoute(item.route), item, name: this.locked(item) ? this.nameOf(item) : item.name, icon: menuIcon(item.icon, !item.route), parent: item.parent_ref ?? null,
      module: item.module_key ?? null, rights: item.privilege_ids, shown: item.is_active, greyed: item.is_disabled,
    });
  }

  private show(draft: Draft): void {
    this.panelProblem.set(null);
    this.draft.set(draft);
    this.loadViews(draft.entity);
  }

  protected set(change: Partial<Draft>): void { this.draft.update(draft => draft && { ...draft, ...change }); }

  protected pickType(entity: string | null): void {
    // An entry is called after its record type until somebody names it.
    const { name = '', entity: before = null } = this.draft() ?? {};
    const own = name.trim() && name !== this.typeName(before);
    this.set({ entity, view: null, ...(own ? {} : { name: this.typeName(entity) }) });
    this.loadViews(entity);
  }

  private typeName(entity: string | null): string { return entity ? this.names.label(entity) : ''; }

  private loadViews(entity: string | null): void {
    this.views.set([]);
    if (!entity) return;
    this.viewApi.listAvailable(entity).subscribe({
      next: views => {
        if (this.draft()?.entity === entity) this.views.set(views.filter(view => !view.is_mine).map(view => ({ id: view.id, name: this.names.shipped(view.name, entity) })));
      },
      // Then the entry opens the list as usual.
      error: () => undefined,
    });
  }

  protected addRight(option: ComboOption | null): void {
    const rights = this.draft()?.rights ?? [];
    if (option && !rights.includes(option.value)) this.set({ rights: [...rights, option.value] });
  }

  async save(): Promise<void> {
    const draft = this.draft();
    const items = this.items();
    if (!draft || !items || this.saving() || this.entryLocked()) return;
    const route = writeRoute(draft);
    if (!draft.name.trim() || route === '' || (route && !route.startsWith('/'))) { this.panelProblem.set(this.lang.translate('menuManager.needs')); return; }
    const { item, parent } = draft;
    const last = entriesIn(items, parent, this.nameOf).at(-1);
    const change: SidebarMutation = {
      ...(item ? this.bodyOf(item) : { color: null }),
      name: draft.name.trim(), route, icon: draft.icon, parent_ref: parent, module_key: draft.module, privilege_ids: [...draft.rights],
      is_active: draft.shown, is_disabled: draft.greyed,
      display_order: item && item.parent_ref === parent ? item.display_order : placeBetween(last?.display_order, undefined),
    };
    this.saving.set(true);
    this.panelProblem.set(null);
    try {
      this.keep(await firstValueFrom(item ? this.admin.updateSidebarItem(item.id, change) : this.admin.createSidebarItem(change)));
      if (parent) this.opened.update(opened => new Set(opened).add(parent));
      this.draft.set(null);
    } catch (e) {
      this.panelProblem.set(this.lang.errorText(e as ApiError));
    } finally {
      this.saving.set(false);
    }
  }

  async change(item: SidebarAdminItem, change: Partial<SidebarMutation>): Promise<void> {
    this.problem.set(null);
    try { this.keep(await firstValueFrom(this.admin.updateSidebarItem(item.id, { ...this.bodyOf(item), ...change }))); }
    catch (e) { this.problem.set(this.lang.errorText(e as ApiError)); }
  }

  /** The entry as it is stored now; the menu beside the page follows. */
  private keep(saved: SidebarAdminItem): void {
    this.items.update(items => [...(items ?? []).filter(item => item.id !== saved.id), saved]);
    this.menu.load();
  }

  private bodyOf({ id: _id, owner_layer: _layer, ...body }: SidebarAdminItem): SidebarMutation { return body; }

  // ── moving ─────────────────────────────────────────────────────────────
  protected moveUp({ item, above }: MenuRow): void { if (above) void this.place(item, item.parent_ref ?? null, above, 'before'); }
  protected moveDown({ item, below }: MenuRow): void { if (below) void this.place(item, item.parent_ref ?? null, below, 'after'); }

  private place(item: SidebarAdminItem, parent: string | null, beside: SidebarAdminItem | null, where: 'before' | 'after'): Promise<void> {
    const others = entriesIn(this.items() ?? [], parent, this.nameOf).filter(other => other.id !== item.id && (this.all() || other.is_active));
    const at = beside ? others.findIndex(other => other.id === beside.id) + (where === 'after' ? 1 : 0) : 0;
    return this.change(item, { parent_ref: parent, display_order: placeBetween(others[at - 1]?.display_order, others[at]?.display_order) });
  }

  protected lift(event: DragEvent, row: MenuRow): void {
    this.lifted = row.item;
    event.dataTransfer?.setData('text/plain', row.name);
  }

  /** Above or below an entry, or into a group. */
  protected hover(event: DragEvent, row: MenuRow): void {
    const item = this.lifted;
    if (!item || standsIn(this.items() ?? [], row.item.id, item.id)) { this.over.set(null); return; }
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const down = box.height ? (event.clientY - box.top) / box.height : 0;
    const where = !row.item.route || row.count ? (down < .3 ? 'before' : 'into') : down < .5 ? 'before' : 'after';
    const now = this.over();
    if (now?.id !== row.item.id || now.where !== where) this.over.set({ id: row.item.id, where });
  }

  /** The entry comes down where the pointer let go. */
  protected lay(): void {
    const [item, over] = [this.lifted, this.over()];
    this.lifted = null;
    this.over.set(null);
    const target = over && this.items()?.find(one => one.id === over.id);
    if (!item || !over || !target) return;
    if (over.where === 'into') {
      this.opened.update(opened => new Set(opened).add(target.id));
      void this.place(item, target.id, null, 'before');
    } else void this.place(item, target.parent_ref ?? null, target, over.where);
  }
}
