import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe, UnsavedWork } from '@attome/base';
import { ComboComponent, type ComboOption, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { AdminService, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { EntityService, fieldShape, holdsState } from '@attome/xrm/core/entity/data';
import { ConditionsComponent, isMadeHeading } from '@attome/xrm/core/entity/list';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import {
  type DayClock, type ListCondition, asSet, choicesOf, conditionFields, isComplete, savedFiltersOf, viewConditions,
} from '@attome/xrm/core/entity/shared';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import {
  QueryAdminService, type QueryColumnDef, type QueryDetail, QueryService, ViewAdminService, type ViewBody, type ViewDetail, type ViewKind,
} from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { catchError, firstValueFrom, map, of } from 'rxjs';
import { AddColumnComponent, type ColumnField, columnField, everyRecordColumns } from '@attome/xrm/core/query/parts';
import { ChartSettingsComponent } from './chart-settings.component';
import { withField } from './select-list';
import { type ColumnDraft, columnFor, isLinked, matchColumns, moved, plainSelect } from './view-columns';
import {
  EDITABLE_VIEW_KINDS, EMPTY_VIEW_KIND_DRAFT, type ViewKindDraft, buildViewMetadata, draftFromMetadata, parseWipLimits, withLimit,
} from './view-kind-metadata';

const ICONS: Readonly<Record<ViewKind, string>> = {
  list: 'las la-list', kanban: 'las la-columns', calendar: 'las la-calendar', timeline: 'las la-stream', chart: 'las la-chart-bar', map: 'las la-map-marked-alt',
};
let nextKey = 1;

/**
 * How a record type's records are listed: as a table, a board, a calendar, a
 * chart or a map, with which columns, and only which records. Everything is
 * chosen by the name of a field; the SQL that reads the records follows, and
 * stands folded away below. A view that came with an app is only shown; a copy
 * of it (`?copy=`) can be changed.
 */
@Component({
  selector: 'xrm-view-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddColumnComponent, ChartSettingsComponent, ComboComponent, ConditionsComponent, MenuComponent, MessageComponent, ModalComponent,
    NgTemplateOutlet, PageHeaderComponent, RouterLink, TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './view-editor.component.html',
  styles: `
    .limits { display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: .75rem 1rem; margin-block-start: .75rem; }
    td > input[type='text'] { min-inline-size: 10rem; inline-size: 100%; }
  `,
})
export class ViewEditorComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly api = inject(ViewAdminService);
  private readonly queryApi = inject(QueryAdminService);
  private readonly runs = inject(QueryService);
  private readonly entities = inject(EntityService);
  private readonly admin = inject(AdminService);
  private readonly names = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly changesets = inject(ChangesetContextService);

  /** The view's id, or `new`. */
  readonly id = input.required<string>();
  /** A new view starts as a copy of this one. */
  readonly copy = input<string>();
  readonly isNew = computed(() => !this.id() || this.id() === 'new');

  readonly loading = signal(true);
  readonly loadError = signal<string | null>(null);
  readonly saving = signal(false);
  readonly saved = signal(false);
  readonly reading = signal(false);
  readonly problem = signal<string | null>(null);
  readonly addProblem = signal(false);
  readonly advanced = signal(false);
  private readonly changed = signal(false);

  /** The view as it is stored: the one that is open, or the one that is copied. */
  readonly view = signal<ViewDetail | null>(null);
  readonly schema = signal<EntitySchema | null>(null);
  readonly query = signal<QueryDetail | null>(null);

  readonly name = signal('');
  readonly entity = signal<string | null>(null);
  readonly isMain = signal(false);
  readonly kind = signal<ViewKind>('list');
  readonly draft = signal<ViewKindDraft>(EMPTY_VIEW_KIND_DRAFT);
  readonly columns = signal<readonly ColumnDraft[]>([]);
  readonly conditions = signal<readonly ListCondition[]>([]);
  readonly order = signal<{ field: string; descending: boolean }>({ field: '', descending: false });
  readonly sql = signal('');
  readonly leading = signal<ColumnDraft | null>(null);
  readonly queries = signal<ComboOption[]>([]);
  /** The view has no columns of its own: the server gives it the usual ones of its record type. */
  private usual = false;
  /** The SQL was written by hand since its columns were last read. */
  private unread = false;
  private turn = 0;

  protected readonly kinds = EDITABLE_VIEW_KINDS;
  protected readonly icons = ICONS;
  protected readonly example = '/xrm/entity/account/form?id={{account_ref}}';
  protected readonly linked = isLinked;

  readonly locked = computed(() => !this.isNew() && isLockedLayer(this.changesets, this.view()?.owner_layer));
  readonly heading = computed(() => {
    const view = this.view();
    return !this.isNew() && view ? this.names.shipped(view.name, view.entity_name) : this.lang.translate('viewPages.add');
  });
  readonly fields = computed<readonly FieldSchema[]>(() => this.schema()?.fields ?? []);
  readonly narrowable = computed(() => conditionFields(this.fields(), null, this.lang.intlLocale()));
  readonly shown = computed(() => this.columns().filter(column => column.is_visible));
  readonly taken = computed(() => this.shown().map(column => column.name));
  /** Columns that were taken out, and those of the query that are no field of the record type. */
  readonly hidden = computed<ColumnField[]>(() => this.columns().filter(column => !column.is_visible)
    .map(column => ({ name: column.name, label: this.labelOf(column), shape: { name: column.name, type: column.data_type } })));
  /** Everything the query returns, by the heading it has. */
  readonly named = computed(() => this.columns().filter(column => !isLinked(column))
    .map(column => ({ name: column.name, label: this.ownHeading(column) || this.labelOf(column) })));
  /** The fields that suit each setting of a kind. */
  readonly offered = computed(() => {
    const fields = this.narrowable();
    const typed = fields.map(field => ({ name: field.name, label: field.display_name || field.name, type: fieldShape(field).type, field }));
    const choices = typed.filter(one => one.type === 'choice' && !(one.field.options as { multi?: boolean } | null)?.multi);
    return {
      choices,
      states: typed.filter(one => choices.includes(one) || (one.type === 'text' && holdsState(one.field))),
      days: typed.filter(one => one.type === 'date' || one.type === 'date_time'),
      places: typed.filter(one => one.type === 'geolocation'),
      words: typed.filter(one => one.type === 'text'),
    };
  });
  /** The columns of the board, with the most cards each should hold. */
  readonly limits = computed(() => {
    const { stateField, wipLimits } = this.draft();
    const limits = parseWipLimits(wipLimits) ?? {};
    const field = this.fields().find(one => one.name === stateField);
    const states = field ? choicesOf(field, this.lang.current()) : [];
    const others = Object.keys(limits).filter(value => !states.some(state => state.value === value)).map(value => ({ value, label: value }));
    return [...states, ...others].map(state => ({ ...state, most: limits[state.value] as number | undefined }));
  });

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      this.id();
      this.copy();
      untracked(() => void this.open());
    });
    effect(() => {
      if (this.advanced()) untracked(() => this.loadQueries());
    });
  }

  // ── reading ────────────────────────────────────────────────────────────
  async open(): Promise<void> {
    const from = this.isNew() ? this.copy() : this.id();
    const turn = ++this.turn;
    this.loadError.set(null);
    if (!this.isNew() && this.view()?.id === from) return; // It was saved here just now.
    this.problem.set(null);
    this.saved.set(false);
    if (!from) { this.loading.set(false); return; }
    this.loading.set(true);
    try {
      const view = await firstValueFrom(this.api.get(from));
      const parts = await this.partsOf(view);
      if (turn !== this.turn) return;
      const name = this.names.shipped(view.name, view.entity_name);
      this.view.set(view);
      this.entity.set(view.entity_name);
      this.isMain.set(!this.isNew() && view.is_default);
      this.kind.set(view.kind ?? 'list');
      this.draft.set(draftFromMetadata(this.kind(), view.view_metadata));
      this.take(parts);
      this.conditions.set(viewConditions(view.view_metadata).map(each => asSet(each, this.fieldOf(each.field))));
      const order = typeof view.view_metadata?.['sort'] === 'string' ? view.view_metadata['sort'] : '';
      this.order.set({ field: order.replace(/^-/, ''), descending: order.startsWith('-') });
      this.name.set(this.isNew() ? this.lang.translate('queryPages.copyOf', { name }) : this.locked() ? name : view.name);
      this.changed.set(false);
    } catch (e) {
      if (turn === this.turn) this.loadError.set(this.lang.errorText(e as ApiError));
    } finally {
      if (turn === this.turn) this.loading.set(false);
    }
  }

  /** A new view starts with the columns and the SQL of the list the record type already has. */
  async pickType(entity: string | null): Promise<void> {
    this.entity.set(entity);
    this.schema.set(null);
    this.problem.set(null);
    if (!entity) return;
    this.touch();
    const turn = ++this.turn;
    try {
      const views = await firstValueFrom(this.api.listAvailable(entity));
      const lists = views.filter(view => view.kind === 'list' && !view.is_mine);
      const main = lists.find(view => view.is_default) ?? lists[0];
      const parts = main ? await this.partsOf(await firstValueFrom(this.api.get(main.id))) : await this.plainParts(entity);
      if (turn === this.turn) this.take(parts);
    } catch (e) {
      if (turn === this.turn) this.problem.set(this.lang.errorText(e as ApiError));
    }
  }

  private async partsOf(view: ViewDetail) {
    const usual = !view.table_definition?.length;
    const [schema, query, columns] = await Promise.all([
      firstValueFrom(this.entities.getSchema(view.entity_name)),
      firstValueFrom(this.queryApi.getQuery(view.sql_query_ref)),
      usual ? this.usualColumns(view) : Promise.resolve(view.table_definition ?? []),
    ]);
    return { schema, query, sql: query.sql_query, columns, usual };
  }

  private async plainParts(entity: string) {
    const schema = await firstValueFrom(this.entities.getSchema(entity));
    const sql = plainSelect(entity, schema.primary_name_attribute);
    return { schema, query: null, sql, columns: matchColumns([], await firstValueFrom(this.queryApi.describeQuery(sql, schema.id))), usual: false };
  }

  /** The columns the server gives a view that names none. */
  private usualColumns(view: ViewDetail): Promise<readonly QueryColumnDef[]> {
    return firstValueFrom(this.runs.execute({ entity: view.entity_name, view_id: view.id, page: 1, page_size: 1 })
      .pipe(map(answer => answer.data.columns), catchError(() => of([]))));
  }

  private take(parts: { schema: EntitySchema; query: QueryDetail | null; sql: string; columns: readonly QueryColumnDef[]; usual: boolean }): void {
    this.schema.set(parts.schema);
    this.query.set(parts.query);
    this.sql.set(parts.sql);
    this.columns.set(parts.columns.map(column => ({ ...column, key: nextKey++ })));
    this.usual = parts.usual;
    this.unread = false;
  }

  private loadQueries(): void {
    if (this.queries().length) return;
    this.queryApi.listQueries().subscribe({
      next: all => this.queries.set(all.map(one => ({ value: one.id, label: this.names.shipped(one.name, one.entity_logical_name) }))),
      error: () => undefined,
    });
  }

  // ── columns ────────────────────────────────────────────────────────────
  protected labelOf(column: QueryColumnDef): string {
    if (isLinked(column)) return column.display_name;
    const field = this.fieldOf(column.name);
    const every = field ? undefined : everyRecordColumns(this.lang).find(one => one.name === column.name);
    return field ? columnField(field).label : every?.label ?? column.name.replaceAll('_', ' ');
  }

  /** The heading somebody wrote; empty for the field's own label. */
  protected ownHeading(column: QueryColumnDef): string { return isMadeHeading(column) ? '' : column.display_name; }

  protected setHeading(column: ColumnDraft, heading: string): void {
    this.change(column, { display_name: heading.trim() ? heading : column.name.replaceAll('_', ' ') });
  }

  protected change(column: ColumnDraft, change: Partial<QueryColumnDef>): void {
    this.arrange(this.columns().map(one => (one.key === column.key ? { ...one, ...change } : one)));
  }

  /** `from` and `to` count the columns that are shown. */
  protected move(from: number, to: number): void {
    const shown = moved(this.shown(), from, to);
    this.arrange([...shown, ...this.columns().filter(column => !column.is_visible)]);
  }

  /** A list's readers can still show it for themselves, unless it belongs to a linked record. */
  protected takeOut(column: ColumnDraft): void {
    if (isLinked(column)) this.arrange(this.columns().filter(one => one.key !== column.key));
    else this.change(column, { is_visible: false });
  }

  protected setRoute(route: string): void {
    const column = this.leading();
    if (column) this.change(column, { route_template: route.trim(), is_clickable: !!route.trim() });
    this.leading.set(null);
  }

  async addColumn(column: ColumnField): Promise<void> {
    if (!(await this.include(column))) return;
    const added = this.columns().find(one => one.name === column.name);
    if (added) this.arrange([...this.columns().filter(one => one !== added), { ...added, is_visible: true }]);
  }

  private arrange(columns: readonly ColumnDraft[]): void {
    this.columns.set(columns);
    this.usual = false;
    this.touch();
  }

  /** Sees to it that the query returns this field; it is not shown by that alone. */
  private async include(column: ColumnField): Promise<boolean> {
    this.addProblem.set(false);
    if (this.columns().some(one => one.name === column.name)) return true;
    if (!isLinked(column)) {
      const sql = await this.sqlWith(column.name);
      if (!sql) {
        this.addProblem.set(true);
        this.advanced.set(true);
        return false;
      }
      this.sql.set(sql);
    }
    this.arrange([...this.columns(), { ...columnFor(column), is_visible: false, key: nextKey++ }]);
    return true;
  }

  /** The SQL with this field in it, as the server accepts it; null when a person has to write it. */
  private async sqlWith(field: string): Promise<string | null> {
    const returns = async (sql: string) => (await firstValueFrom(this.queryApi.describeQuery(sql, this.schema()?.id))).some(one => one.name === field);
    try {
      if (await returns(this.sql())) return this.sql();
      const next = withField(this.sql(), this.entity() ?? '', field);
      return next && (await returns(next)) ? next : null;
    } catch {
      return null;
    }
  }

  // ── the other settings ─────────────────────────────────────────────────
  protected set(change: Partial<ViewKindDraft>): void {
    this.draft.update(draft => ({ ...draft, ...change }));
    this.touch();
  }

  /** A field that a board or a calendar needs has to be among what the query returns. */
  protected async setField(key: Exclude<keyof ViewKindDraft, 'chart'>, name: string): Promise<void> {
    this.set({ [key]: name, ...(key === 'stateField' ? { wipLimits: '' } : {}) });
    const field = this.fieldOf(name);
    if (field) await this.include(columnField(field));
  }

  protected setLimit(state: string, most: string): void {
    this.set({ wipLimits: withLimit(parseWipLimits(this.draft().wipLimits) ?? {}, state, most) });
  }

  /** The fields to choose from; one that is chosen but not among them stays. */
  protected withChosen(fields: readonly { name: string; label: string }[], chosen: string): readonly { name: string; label: string }[] {
    if (!chosen || fields.some(field => field.name === chosen)) return fields;
    return [...fields, { name: chosen, label: this.fieldOf(chosen)?.display_name ?? chosen }];
  }

  protected sortBy(field: string, descending = this.order().descending): void {
    this.order.set({ field, descending: !!field && descending });
    this.touch();
  }

  protected writeSql(sql: string): void {
    this.sql.set(sql);
    this.unread = true;
    this.touch();
  }

  protected async useQuery(id: string | undefined): Promise<void> {
    if (!id || id === this.query()?.id) return;
    try {
      const query = await firstValueFrom(this.queryApi.getQuery(id));
      this.query.set(query);
      this.writeSql(query.sql_query);
      await this.readColumns();
    } catch (e) { this.problem.set(this.lang.errorText(e as ApiError)); }
  }

  protected async read(): Promise<void> {
    this.problem.set(null);
    this.reading.set(true);
    try { await this.readColumns(); }
    catch (e) { this.problem.set(this.lang.errorText(e as ApiError)); }
    finally { this.reading.set(false); }
  }

  private async readColumns(): Promise<void> {
    const returned = await firstValueFrom(this.queryApi.describeQuery(this.sql().trim(), this.schema()?.id));
    const keys = new Map(this.columns().map(column => [column.name, column.key]));
    this.arrange(matchColumns(this.columns(), returned).map(({ ...column }) => ({ ...column, key: keys.get(column.name) ?? nextKey++ })));
    this.unread = false;
    this.addProblem.set(false);
  }

  protected touch(): void {
    this.changed.set(true);
    this.saved.set(false);
  }

  private fieldOf(name: string): FieldSchema | undefined { return this.fields().find(field => field.name === name); }

  // ── saving ─────────────────────────────────────────────────────────────
  async save(): Promise<void> {
    if (this.saving() || this.locked()) return;
    const [name, entity, schema] = [this.name().trim(), this.entity(), this.schema()];
    if (!name || !entity || !schema) { this.problem.set(this.lang.translate('viewPages.needs')); return; }
    if (!this.sql().trim()) { this.problem.set(this.lang.translate('queryPages.needSql')); return; }
    const stored = this.view();
    const metadata = buildViewMetadata(this.kind(), this.draft(), this.settings(), stored?.kind ?? this.kind());
    if (!metadata.ok) { this.problem.set(this.lang.translate(metadata.errorKey)); return; }
    this.problem.set(null);
    this.saving.set(true);
    try {
      if (this.unread) await this.readColumns();
      const query = await this.saveQuery(name, entity);
      const type = stored?.entity_logical_name ?? (await this.typeId(entity));
      const body: ViewBody = {
        name, entity_logical_name: type, sql_query_ref: query.id, is_default: this.isMain(), kind: this.kind(), view_metadata: metadata.metadata,
        icon: stored?.icon && stored.kind === this.kind() ? stored.icon : ICONS[this.kind()],
        table_definition: this.usual ? null : this.columns().map(({ key: _, ...column }) => column),
      };
      const view = await firstValueFrom(this.isNew() ? this.api.create(body) : this.api.update(this.id(), body));
      const isNew = this.isNew();
      this.query.set(query);
      this.sql.set(query.sql_query);
      this.view.set(view);
      this.changed.set(false);
      this.saved.set(true);
      if (isNew) void this.router.navigate(['/xrm/admin/views', view.id], { replaceUrl: true });
    } catch (e) {
      this.problem.set(this.lang.errorText(e as ApiError));
    } finally {
      this.saving.set(false);
    }
  }

  /** The stored settings with this page's conditions and order in them; what the page does not show stays. */
  private settings(): Record<string, unknown> {
    const { filters: _filters, sort: _sort, ...others } = this.view()?.view_metadata ?? {};
    const filters = this.conditions().filter(isComplete).flatMap(each => savedFiltersOf(each, this.fieldOf(each.field), this.clock()));
    const { field, descending } = this.order();
    return { ...others, ...(filters.length ? { filters } : {}), ...(field ? { sort: `${descending ? '-' : ''}${field}` } : {}) };
  }

  /** A view's own query follows its columns. One that came with an app, or that another view started with, is left alone and a new one is made. */
  private async saveQuery(name: string, entity: string): Promise<QueryDetail> {
    const stored = this.query();
    const sql_query = this.sql().trim();
    if (stored && stored.sql_query.trim() === sql_query) return stored;
    if (stored && !this.isNew() && !isLockedLayer(this.changesets, stored.owner_layer)) {
      return firstValueFrom(this.queryApi.updateQuery(stored.id, { sql_query }));
    }
    return firstValueFrom(this.queryApi.createQuery({
      name: `${this.names.label(entity)}: ${name}`, sql_query,
      required_privilege: stored?.required_privilege ?? `${entity}.read`, is_report: stored?.is_report ?? false,
    }));
  }

  private async typeId(entity: string): Promise<string> {
    const types = await firstValueFrom(this.admin.listEntities());
    return types.find(type => type.logicalname === entity)?.id ?? '';
  }

  private clock(): DayClock {
    return { today: this.format.today(), startOf: day => this.format.at(day).toISOString() };
  }
}
