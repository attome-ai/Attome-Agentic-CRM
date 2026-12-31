import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe, compareText } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import {
  AdminService, DevToolsInfo, EntityMeta, MenuService, ScaffoldKind, ScaffoldResult, listedType, menuPages,
} from '@attome/xrm/core/admin/data';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';

/** A record type with the area of the menu it stands in; empty when the menu does not hold it. */
export interface RecordTypeRow extends EntityMeta {
  area: string;
}

/**
 * Every record type of this deployment, found by name or by the area of the
 * menu it stands in; opening one shows its fields. On a developer's own
 * server a row also makes a starting form or list component for its type.
 */
@Component({
  selector: 'attome-metadata-manager',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CellDirective, DataTableComponent, MenuComponent, ModalComponent, OwnerLayerBadgeComponent, PageHeaderComponent, RouterLink, RowActionsDirective,
    TranslatePipe,
  ],
  templateUrl: './entity-manager.component.html',
})
export class EntityManagerComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(AdminService);
  private readonly menu = inject(MenuService);

  readonly entities = signal<EntityMeta[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly query = signal('');
  /** The menu area to show; `''` for all, `'-'` for the types no menu entry opens. */
  readonly area = signal('');

  /** What a developer's own server offers; null everywhere else, and then its menu entries are not there. */
  readonly devTools = signal<DevToolsInfo | null>(null);
  readonly making = signal<{ entity: EntityMeta; kind: ScaffoldKind } | null>(null);
  readonly folder = signal('');
  readonly busy = signal(false);
  readonly makeError = signal<string | null>(null);
  readonly made = signal<ScaffoldResult | null>(null);

  readonly rows = computed<RecordTypeRow[] | null>(() => {
    const areas = new Map<string, string>();
    for (const area of [...this.menu.work(), ...(this.menu.administration()?.child ?? [])]) {
      for (const page of menuPages([area])) {
        const type = listedType(page.route);
        if (type && !areas.has(type)) areas.set(type, area.name);
      }
    }
    return this.entities()?.map(entity => ({ ...entity, area: areas.get(entity.logicalname) ?? '' })) ?? null;
  });
  readonly areas = computed(() => [...new Set((this.rows() ?? []).map(row => row.area).filter(Boolean))].sort(compareText));
  readonly shown = computed(() => {
    const words = this.query().trim().toLowerCase();
    const area = this.area();
    return this.rows()?.filter(row => (!area || row.area === (area === '-' ? '' : area))
      && (!words || row.name.toLowerCase().includes(words) || row.logicalname.includes(words.replace(/\s+/g, '_')))) ?? null;
  });

  readonly columns = computed<DataColumn<RecordTypeRow>[]>(() => [
    { key: 'name', label: this.lang.translate('recordTypes.name'), codeName: row => row.logicalname,
      link: row => `/xrm/admin/entity?id=${row.id}` },
    { key: 'area', label: this.lang.translate('recordTypes.area') },
    { key: 'attribute_count', label: this.lang.translate('recordTypes.fields'), kind: 'number' },
    { key: 'owner_layer', label: this.lang.translate('recordTypes.layer'), wideOnly: true },
  ]);

  constructor() {
    this.load();
    this.svc.devToolsAvailable().subscribe({ next: tools => this.devTools.set(tools), error: () => this.devTools.set(null) });
  }

  load(): void {
    this.error.set(null);
    this.svc.listEntities().subscribe({
      next: entities => this.entities.set(entities),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  clear(): void {
    this.query.set('');
    this.area.set('');
  }

  /** Opens the panel that makes a component, with a folder the server will accept already written in. */
  openMake(entity: EntityMeta, kind: ScaffoldKind): void {
    const base = this.devTools()?.suggested_dir ?? '';
    this.folder.set(base ? `${base}${base.includes('\\') ? '\\' : '/'}${entity.logicalname.replace(/_/g, '-')}` : '');
    this.makeError.set(null);
    this.made.set(null);
    this.making.set({ entity, kind });
  }

  make(): void {
    const target = this.making();
    const folder = this.folder().trim();
    if (!target || !folder || this.busy()) return;
    this.busy.set(true);
    this.makeError.set(null);
    this.svc.scaffoldComponent(target.entity.id, target.kind, folder).subscribe({
      next: made => { this.busy.set(false); this.made.set(made); },
      error: (e: ApiError) => { this.busy.set(false); this.makeError.set(this.lang.errorText(e)); },
    });
  }
}
