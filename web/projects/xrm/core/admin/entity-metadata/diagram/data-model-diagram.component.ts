import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { type ApiError, compareText, LangService, LocalFormat, ScreenService, TranslatePipe } from '@attome/base';
import {
  CellDirective, type DataColumn, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, type Tone,
} from '@attome/base/ui';
import { AdminService, type AttributeMeta, type EntityDetail, type EntityMeta, type ImpactChange, type RelationshipDef } from '@attome/xrm/core/admin/data';
import { ImpactPanelComponent } from '@attome/xrm/core/admin/governance';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { DraftReviewComponent } from './draft-review.component';
import { type DiagramNode, layoutDiagram, NODE } from './layout';
import { RefactorDialogComponent } from './refactor-dialog.component';

type FieldChange = Exclude<ImpactChange, 'other'>;

/** Catalogue keys, spelled out so the catalogue coverage check sees each one. */
const CHANGE_KEYS: Record<FieldChange, string> = {
  delete: 'dataModel.change_delete',
  rename: 'dataModel.change_rename',
  retype: 'dataModel.change_retype',
};

/** One link of the record type to another (or to itself). */
interface TypeLink { id: string; entity: string; name: string; how: string; via: string }

/** Who may read a field: a word for each label, and a colour for those few people may see. */
const TONES: Readonly<Record<string, Tone>> = { secret: 'danger', health: 'danger', financial: 'warning', personal: 'warning' };

/**
 * A1-T14: the data model as a drawing. The chosen record type stands in the
 * middle with what it looks up, what looks it up, what it is linked to and
 * what it extends around it; its fields and links are listed below, and
 * before a field is deleted, renamed or given another type, "what uses it"
 * asks the lineage. Restructuring and drafting with AI open beside the page.
 */
@Component({
  selector: 'xrm-data-model-diagram',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CellDirective, DataTableComponent, DraftReviewComponent, ImpactPanelComponent, MenuComponent, MessageComponent, ModalComponent,
    PageHeaderComponent, RefactorDialogComponent, RouterLink, RowActionsDirective, TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './data-model-diagram.component.html',
  styles: `
    .dm-map { overflow-x: auto; }
    svg { display: block; inline-size: 100%; min-inline-size: 44rem; }
    .dm-node { cursor: pointer; }
    .dm-node[data-role='center'] { cursor: default; }
    .dm-node rect { fill: var(--color-bg-alt); stroke: var(--color-border); }
    .dm-node:is(:hover, :focus-visible):not([data-role='center']) rect { stroke: var(--color-accent); fill: var(--color-accent-soft); }
    .dm-node:focus-visible { outline: none; }
    .dm-node[data-role='center'] rect { fill: var(--color-accent); stroke: none; }
    .dm-node text { fill: var(--color-text-primary); font-size: var(--text-label); font-weight: 500; dominant-baseline: central; text-anchor: middle; }
    .dm-node[data-role='center'] text { fill: var(--color-on-accent); font-weight: 600; }
    .dm-edge { fill: none; stroke: var(--color-text-secondary); stroke-opacity: .55; }
    .dm-edge[data-kind='extends'] { stroke-dasharray: 5 4; }
  `,
})
export class DataModelDiagramComponent {
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly fieldNames = inject(FieldNames);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);
  protected readonly screen = inject(ScreenService);

  /** `?type=`: the record type to show first. */
  readonly type = input<string>();

  protected readonly box = NODE;
  readonly parts = ['fields', 'links', 'uses'] as const;
  readonly changes: readonly FieldChange[] = ['delete', 'rename', 'retype'];

  /** Every record type, by name; `null` until they are here. */
  readonly types = signal<readonly EntityMeta[] | null>(null);
  readonly relationships = signal<readonly RelationshipDef[]>([]);
  readonly centerName = signal<string | null>(null);
  readonly detail = signal<EntityDetail | null>(null);
  readonly error = signal<string | null>(null);
  readonly detailError = signal<string | null>(null);
  readonly words = signal('');
  readonly part = signal<'fields' | 'links' | 'uses'>('fields');
  /** The whole neighbourhood, not only the first of each side. */
  readonly everything = signal(false);
  readonly checking = signal<{ field: AttributeMeta; change: FieldChange } | null>(null);
  readonly refactoring = signal(false);
  readonly drafting = signal(false);

  readonly found = computed(() => {
    const words = this.words().trim().toLowerCase();
    return (this.types() ?? []).filter(type => !words || type.name.toLowerCase().includes(words) || type.logicalname.includes(words));
  });
  readonly center = computed(() => this.types()?.find(type => type.logicalname === this.centerName()) ?? null);
  /** Its fields, named in the reader's language. */
  readonly fields = computed(() => {
    const detail = this.detail();
    const fields = (detail?.attributes ?? []).filter(field => field.is_active);
    return this.lang.current() === 'ar' ? fields.map(field => ({ ...field, name: this.fieldNames.of(detail!.logicalname, field.logicalname) })) : fields;
  });
  readonly diagram = computed(() => {
    const center = this.center();
    return center ? layoutDiagram(center, this.detail(), this.types() ?? [], this.relationships(), this.lang.isRtl(), this.everything()) : null;
  });
  readonly extended = computed(() => this.diagram()?.edges.some(edge => edge.kind === 'extends') ?? false);

  readonly links = computed<TypeLink[]>(() => {
    const center = this.center();
    if (!center) return [];
    const types = this.types() ?? [];
    const self = center.logicalname;
    const link = (how: string, entity: string, via = ''): TypeLink => ({
      id: `${how}:${entity}:${via}`, entity, name: types.find(type => type.logicalname === entity)?.name ?? entity,
      how: this.lang.translate(`dataModel.how.${how}`), via,
    });
    const base = types.find(type => type.id === center.extends_entity_id);
    return [
      ...(base ? [link('base', base.logicalname)] : []),
      ...types.filter(type => type.extends_entity_id === center.id).map(type => link('derived', type.logicalname)),
      ...this.fields().filter(field => field.lookup_entity_name).map(field => link('lookup', field.lookup_entity_name!, field.name)),
      ...(this.detail()?.referenced_by ?? []).filter(one => one.entity !== self).map(one => link('child', one.entity, one.attribute_name)),
      ...this.relationships().filter(one => one.is_active && (one.entity_a === self || one.entity_b === self))
        .map(one => link('related', one.entity_a === self ? one.entity_b : one.entity_a, one.entity_a === self ? one.role_b : one.role_a)),
    ];
  });

  readonly columns = computed<DataColumn<AttributeMeta>[]>(() => [
    { key: 'name', label: this.lang.translate('recordType.fields.name'), note: field => field.logicalname },
    { key: 'field_type', label: this.lang.translate('recordType.fields.holds'), value: field => this.holds(field) },
    { key: 'sensitivity', label: this.lang.translate('dataModel.sensitivity'), value: field => this.sensitivityOf(field) },
  ]);
  readonly linkColumns = computed<DataColumn<TypeLink>[]>(() => [
    { key: 'name', label: this.lang.translate('dataModel.entity') },
    { key: 'how', label: this.lang.translate('dataModel.howLinked') },
    { key: 'via', label: this.lang.translate('dataModel.via') },
  ]);

  constructor() {
    this.load();
    effect(() => {
      const asked = this.type();
      if (asked) untracked(() => this.centerName.set(asked));
    });
    effect(() => {
      if (this.center()) untracked(() => this.read());
    });
  }

  load(): void {
    this.error.set(null);
    this.admin.listEntities().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: list => {
        const locale = this.lang.intlLocale();
        const types = [...list].sort((a, b) => compareText(a.name, b.name, locale));
        this.types.set(types);
        if (!this.centerName()) this.centerName.set((types.find(type => type.logicalname === 'account') ?? types[0])?.logicalname ?? null);
        this.reveal();
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
    this.admin.listRelationships().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: list => this.relationships.set(list),
      error: () => this.relationships.set([]),
    });
  }

  /** Fetches the chosen record type's fields and what points at it. */
  read(): void {
    const center = this.center();
    if (!center) return;
    this.detail.set(null);
    this.detailError.set(null);
    this.everything.set(false);
    this.admin.getEntity(center.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: detail => { if (detail.logicalname === this.centerName()) this.detail.set(detail); },
      error: (e: ApiError) => this.detailError.set(this.lang.errorText(e)),
    });
  }

  pick(name: string): void {
    if (name === this.centerName()) return;
    this.centerName.set(name);
    void this.router.navigate([], { queryParams: { type: name }, replaceUrl: true });
    this.reveal();
  }

  open(node: DiagramNode): void {
    if (node.more) this.everything.set(true);
    else if (node.role !== 'center') this.pick(node.logicalname);
  }

  /** Brings the chosen record type into sight in the list. */
  private reveal(): void {
    afterNextRender(() => {
      this.host.nativeElement.querySelector('.pick-list [aria-current]')?.scrollIntoView?.({ block: 'nearest' });
    }, { injector: this.injector });
  }

  /** A box holds about 22 letters; the whole name shows when the mouse rests on it. */
  protected short(label: string): string {
    return label.length > 23 ? `${label.slice(0, 22).trimEnd()}…` : label;
  }

  protected changeKey(change: FieldChange): string {
    return CHANGE_KEYS[change];
  }

  private holds(field: AttributeMeta): string {
    const target = this.types()?.find(type => type.logicalname === field.lookup_entity_name);
    return field.lookup_entity_name
      ? this.lang.translate('dataModel.linkTo', { type: target?.name ?? field.lookup_entity_name })
      : this.lang.translate(`fieldTypes.${field.field_type}`);
  }

  protected sensitivityOf(field: AttributeMeta): string {
    return this.lang.translate(`entitySettings.label.${field.sensitivity || 'internal'}`);
  }

  protected toneOf(field: AttributeMeta): Tone | null {
    return TONES[field.sensitivity] ?? null;
  }

  check(field: AttributeMeta, change: FieldChange): void {
    this.checking.set({ field, change });
  }
}
