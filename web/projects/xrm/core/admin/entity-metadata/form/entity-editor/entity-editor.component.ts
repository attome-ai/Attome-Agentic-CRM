import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { catchError, of } from 'rxjs';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, MessageComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, type AttributeMeta, DataProfileService, type EntityDetail, fieldTypeIcon, fillRates } from '@attome/xrm/core/admin/data';
import { FormulaEditorComponent } from '@attome/xrm/core/admin/formula-editor';
import { RollupEditorComponent } from '@attome/xrm/core/admin/rollup-editor';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { BinSettingsComponent } from '../../bin-settings/bin-settings.component';
import { FieldChangeDialogComponent, type FieldChangeMode } from '../../field-changes/field-change-dialog/field-change-dialog.component';
import { RecoveryArchiveComponent } from '../../field-changes/recovery-archive/recovery-archive.component';
import { TableHealthComponent } from '../../table-health/table-health.component';
import { LinksPanelComponent } from './links-panel.component';
import { NamesPanelComponent } from './names-panel.component';
import { NumbersPanelComponent } from './numbers-panel.component';

const TABS = ['fields', 'links', 'names', 'numbers', 'bin', 'table', 'archive'] as const;
type Tab = typeof TABS[number];

/** What every record carries besides its own fields (D-005); the server never lists these as fields. */
const BUILT_IN = ['id', 'created_on', 'created_by', 'modified_on', 'modified_by', 'owner', 'active'] as const;

/**
 * One record type: its fields, its links to other record types, its names in
 * other languages, its automatic numbers, what its recycle bin does, the state
 * of its table, and the values its field changes put aside. Every change to a
 * field is previewed first and kept in the open changeset (D-788).
 */
@Component({
  selector: 'attome-metadata-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BinSettingsComponent, CellDirective, DataTableComponent, FieldChangeDialogComponent, FormulaEditorComponent,
    LinksPanelComponent, MenuComponent, MessageComponent, NamesPanelComponent, NumbersPanelComponent, OwnerLayerBadgeComponent,
    PageHeaderComponent, RecoveryArchiveComponent, RollupEditorComponent, RouterLink, RowActionsDirective, TableHealthComponent, TranslatePipe,
  ],
  templateUrl: './entity-editor.component.html',
})
export class EntityEditorComponent {
  private readonly svc = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly profiles = inject(DataProfileService);
  private readonly fieldNames = inject(FieldNames);
  private readonly entityNames = inject(EntityNames);

  readonly id = input.required<string>();
  /** The part to open first (`?tab=links`). */
  readonly tab = input<string | undefined>();

  readonly tabs = TABS;
  readonly builtIn = BUILT_IN;
  readonly part = linkedSignal<Tab>(() => TABS.find(tab => tab === this.tab()) ?? 'fields');

  readonly entity = signal<EntityDetail | null>(null);
  readonly error = signal<string | null>(null);
  /** L6-T7: each field's fill rate in the record type's latest data profile. */
  readonly fillRates = signal<ReadonlyMap<string, number>>(new Map());

  readonly change = signal<{ field: AttributeMeta; mode: FieldChangeMode } | null>(null);
  readonly formula = signal<AttributeMeta | null>(null);
  readonly addingTotal = signal(false);

  readonly name = computed(() => (this.entity() ? this.entityNames.label(this.entity()!.logicalname) : ''));
  readonly fields = computed(() => this.entity()?.attributes ?? null);
  readonly named = computed(() => (this.fields() ?? []).map(field => ({ name: field.logicalname, label: this.fieldName(field) })));
  /** Y2-T15: the lookup fields, for the table's keys (one array per record type, so they load once). */
  readonly lookups = computed(() => (this.fields() ?? []).filter(field => field.field_type === 'lookup')
    .map(field => ({ id: field.id, logicalname: field.logicalname, label: this.fieldName(field) })));

  readonly columns = computed<DataColumn<AttributeMeta>[]>(() => {
    const t = (key: string) => this.lang.translate(`recordType.fields.${key}`);
    const columns: DataColumn<AttributeMeta>[] = [
      { key: 'name', label: t('name'), value: field => this.fieldName(field), codeName: field => field.logicalname },
      { key: 'field_type', label: t('holds'), value: field => this.lang.translate(`fieldTypes.${field.field_type}`) },
      { key: 'is_required', label: t('required'), kind: 'yes-no' },
    ];
    if (this.fillRates().size) columns.push({ key: 'filled', label: t('filled'), kind: 'number', value: field => this.fillRates().get(field.logicalname), written: field => this.format.percent(this.fillRates().get(field.logicalname)! / 100), wideOnly: true });
    return [...columns, { key: 'owner_layer', label: this.lang.translate('recordTypes.layer'), wideOnly: true }];
  });

  readonly icon = fieldTypeIcon;

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => { this.entity.set(null); this.load(id); });
    });
  }

  load(id = this.id()): void {
    this.error.set(null);
    this.svc.getEntity(id).subscribe({
      next: entity => { this.entity.set(entity); this.loadFillRates(entity.logicalname); },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** The rates are only a hint, so a profile that cannot be read shows none. */
  private loadFillRates(entity: string): void {
    this.profiles.latest(entity).pipe(catchError(() => of(null))).subscribe(profile => this.fillRates.set(fillRates(profile)));
  }

  fieldName(field: AttributeMeta): string {
    return this.lang.current() === 'ar' ? this.fieldNames.of(this.entity()?.logicalname ?? '', field.logicalname) : field.name;
  }

  /** What else there is to say about what a field holds: where it links, how long it may be, how it is worked out. */
  detail(field: AttributeMeta): string {
    const options = field.options as { choices?: unknown; expression?: unknown } | null | undefined;
    if (field.lookup_entity_name) return this.entityNames.label(field.lookup_entity_name);
    if (typeof options?.expression === 'string') return options.expression;
    if (Array.isArray(options?.choices)) return this.lang.translate('recordType.fields.choiceCount', { count: options.choices.length, n: this.format.number(options.choices.length) });
    return field.max_length ? this.lang.translate('recordType.fields.upTo', { n: this.format.number(field.max_length) }) : '';
  }

  /** A dialog that changes fields closed; what it changed is read again. */
  closed(changed: boolean): void {
    this.change.set(null);
    this.formula.set(null);
    this.addingTotal.set(false);
    if (changed) this.load();
  }
}
