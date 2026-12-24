import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { AdminService, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { EntityService, fieldShape, targetOf } from '@attome/xrm/core/entity/data';
import { ConditionWords, ConditionsComponent, isTechnical } from '@attome/xrm/core/entity/list';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { type DayClock, asSet, conditionFields } from '@attome/xrm/core/entity/shared';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { QueryAdminService, type QueryDetail } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';
import { AddColumnComponent, type ColumnField, columnField, everyRecordColumns } from '../add-column.component';
import { type ResultColumn, ResultTableComponent } from '../result-table.component';
import {
  BUILDER_FUNCS, type BuilderAggregate, type BuilderFunc, type BuilderGroup, type BuilderState, DATE_BUCKETS, type DateBucket, aliasesOf, buildSpec,
  emptyState, stateFromFilter, stateFromSpec, totalsOf,
} from './query-builder.model';

type Row = Readonly<Record<string, unknown>>;
/** `POST /api/v1/query/run`: rows with a cursor, or groups with their figures. */
interface RunAnswer { items?: Row[]; next_cursor?: string | null; groups?: { keys: Row; values: Row }[] }
interface Result { columns: ResultColumn[]; rows: Row[]; more: boolean }
/** `search.parse_filter`'s outcome. */
interface ParseOutcome { status: string; result?: { status?: string; filter?: { entity: string; where?: unknown } } }

const FIGURES: ReadonlySet<string | null | undefined> = new Set(['number', 'currency']);
const DAYS: ReadonlySet<string | null | undefined> = new Set(['date', 'date_time']);

/**
 * A14-T3: a query made by choosing: a record type, its columns (also those of
 * a linked record), conditions, and totals for each group. The result is
 * shown under the person's own access before anything is saved. A sentence is
 * read by `search.parse_filter` and comes back as a suggestion; nothing
 * changes until the person takes it.
 */
@Component({
  selector: 'xrm-query-builder',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddColumnComponent, ConditionsComponent, MessageComponent, PageHeaderComponent, ResultTableComponent, RouterLink, TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './query-builder.component.html',
  styles: `
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .line > select { inline-size: auto; max-inline-size: 18rem; }
    .type { max-inline-size: 26rem; }
  `,
})
export class QueryBuilderComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly sdk = inject(SdkService);
  private readonly api = inject(QueryAdminService);
  private readonly entities = inject(EntityService);
  private readonly admin = inject(AdminService);
  private readonly names = inject(EntityNames);
  private readonly words = inject(ConditionWords);
  private readonly dialog = inject(DialogService);
  private readonly router = inject(Router);
  private readonly changesets = inject(ChangesetContextService);

  /** A saved query that was made here. */
  readonly id = input<string>();
  /** A new query starts as a copy of this one. */
  readonly copy = input<string>();

  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly problem = signal<string | null>(null);
  readonly tooRich = signal(false);
  readonly saving = signal(false);
  readonly saved = signal(false);
  readonly running = signal(false);
  readonly result = signal<Result | null>(null);
  private readonly changed = signal(false);

  readonly sentence = signal('');
  readonly asking = signal(false);
  readonly declined = signal(false);
  readonly proposal = signal<{ state: BuilderState; schema: EntitySchema; words: { name: string; text: string }[] } | null>(null);

  readonly query = signal<QueryDetail | null>(null);
  readonly schema = signal<EntitySchema | null>(null);
  readonly state = signal<BuilderState>(emptyState());
  /** The fields of linked records that are columns, by their path. */
  private readonly linked = signal<ReadonlyMap<string, ColumnField>>(new Map());
  /** The fields the server can sort by. */
  private readonly sorts = signal<ReadonlySet<string>>(new Set());
  private turn = 0;

  protected readonly funcs = BUILDER_FUNCS;
  protected readonly buckets = DATE_BUCKETS;

  readonly locked = computed(() => !!this.id() && isLockedLayer(this.changesets, this.query()?.owner_layer));
  readonly heading = computed(() => {
    const query = this.query();
    return this.id() && query ? this.names.shipped(query.name, query.entity_logical_name) : this.lang.translate('queryBuilder.title');
  });
  readonly fields = computed<readonly FieldSchema[]>(() => this.schema()?.fields ?? []);
  readonly narrowable = computed(() => conditionFields(this.fields(), null, this.lang.intlLocale()));
  readonly grouped = computed(() => {
    const { groups, aggregates } = totalsOf(this.state());
    return groups.length + aggregates.length > 0;
  });
  readonly spec = computed(() => buildSpec(this.state(), name => this.fieldOf(name), this.clock()));
  /** What the rows can be sorted by: groups and figures, or fields the server keeps an order for. */
  readonly sortable = computed<{ name: string; label: string }[]>(() => {
    if (this.grouped()) return this.totalColumns();
    const kept = this.sorts();
    return [
      ...this.narrowable().filter(field => kept.has(field.name)).map(field => ({ name: field.name, label: field.display_name || field.name })),
      ...everyRecordColumns(this.lang).filter(({ shape }) => DAYS.has(shape.type)),
    ];
  });

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      this.id();
      this.copy();
      untracked(() => void this.open());
    });
  }

  // ── reading ────────────────────────────────────────────────────────────
  async open(): Promise<void> {
    const from = this.id() ?? this.copy();
    if (!from || (this.id() && this.query()?.id === from)) return;
    const turn = ++this.turn;
    this.loadError.set(null);
    this.problem.set(null);
    this.loading.set(true);
    try {
      const query = await firstValueFrom(this.api.getQuery(from));
      const state = query.query_spec ? stateFromSpec(query.query_spec) : null;
      if (turn !== this.turn) return;
      this.query.set(query);
      this.tooRich.set(!state);
      if (state) await this.take(state);
      this.changed.set(false);
    } catch (e) {
      if (turn === this.turn) this.loadError.set(this.lang.errorText(e as ApiError));
    } finally {
      if (turn === this.turn) this.loading.set(false);
    }
  }

  async pickType(entity: string | null): Promise<void> {
    if ((entity ?? '') === this.state().entity) return;
    this.problem.set(null);
    this.schema.set(null);
    this.state.set(emptyState(entity ?? ''));
    this.result.set(null);
    this.changed.set(!!entity);
    if (!entity) return;
    try { await this.take(emptyState(entity)); }
    catch (e) { this.problem.set(this.lang.errorText(e as ApiError)); }
  }

  /** Shows this state, once the fields it names are known. */
  private async take(state: BuilderState): Promise<void> {
    const schema = await firstValueFrom(this.entities.getSchema(state.entity));
    const linked = await this.linkedColumns(schema, state.select.filter(name => name.includes('.')));
    this.schema.set(schema);
    this.linked.set(linked);
    this.result.set(null);
    this.state.set({ ...state, conditions: state.conditions.map(each => asSet(each, schema.fields.find(field => field.name === each.field))) });
    this.admin.getEntity(schema.id).subscribe({
      next: type => this.sorts.set(new Set(type.attributes.filter(field => field.is_sortable).map(field => field.logicalname))),
      // Then only the days every record has are offered.
      error: () => this.sorts.set(new Set()),
    });
  }

  /** What the fields of linked records are called: each path is followed through its links. */
  private async linkedColumns(schema: EntitySchema, paths: readonly string[]): Promise<Map<string, ColumnField>> {
    const found = new Map<string, ColumnField>();
    for (const path of paths) {
      let [from, link] = [schema, null as { name: string; label: string } | null];
      for (const step of path.split('.')) {
        const field = from.fields.find(one => one.name === step);
        if (!field) break;
        const column = columnField(field, link);
        if (column.name === path) { found.set(path, column); break; }
        const target = targetOf(field);
        if (!target) break;
        link = { name: column.name, label: column.label };
        from = await firstValueFrom(this.entities.getSchema(target));
      }
    }
    return found;
  }

  // ── choosing ───────────────────────────────────────────────────────────
  update(change: Partial<BuilderState>): void {
    this.state.update(state => {
      const next = { ...state, ...change };
      // What it was sorted by may be gone, such as a figure that was removed.
      const { groups, aggregates } = totalsOf(next);
      const names = [...groups.map(group => group.field), ...aliasesOf(aggregates)];
      const lost = names.length ? !names.includes(next.sortField) : totalsOf(state).groups.length + totalsOf(state).aggregates.length > 0;
      return lost ? { ...next, sortField: '' } : next;
    });
    this.changed.set(true);
    this.saved.set(false);
  }

  addColumn(column: ColumnField): void {
    if (column.name.includes('.')) this.linked.update(all => new Map(all).set(column.name, column));
    this.update({ select: [...this.state().select, column.name] });
  }

  dropColumn(name: string): void { this.update({ select: this.state().select.filter(one => one !== name) }); }

  addGroup(): void { this.update({ groups: [...this.state().groups, { field: '', bucket: '' }] }); }
  setGroup(at: number, change: Partial<BuilderGroup>): void {
    this.update({ groups: this.state().groups.map((group, i) => (i === at ? { ...group, ...change } : group)) });
  }
  removeGroup(at: number): void { this.update({ groups: this.state().groups.filter((_, i) => i !== at) }); }

  addAggregate(): void { this.update({ aggregates: [...this.state().aggregates, { func: 'count', field: '' }] }); }
  setAggregate(at: number, change: Partial<BuilderAggregate>): void {
    this.update({ aggregates: this.state().aggregates.map((total, i) => {
      if (i !== at) return total;
      const next = { ...total, ...change, alias: undefined };
      return next.field && !this.measurable(next.func).some(field => field.name === next.field) ? { ...next, field: '' } : next;
    }) });
  }
  removeAggregate(at: number): void { this.update({ aggregates: this.state().aggregates.filter((_, i) => i !== at) }); }

  protected isDate(name: string): boolean { return DAYS.has(this.shapeOf(name)?.type); }

  /** The fields a figure can be worked out from. */
  protected measurable(func: BuilderFunc): readonly FieldSchema[] {
    switch (func) {
      case 'sum':
      case 'avg': return this.narrowable().filter(field => FIGURES.has(fieldShape(field).type));
      case 'min':
      case 'max': return this.narrowable().filter(field => FIGURES.has(fieldShape(field).type) || DAYS.has(fieldShape(field).type));
      default: return this.narrowable();
    }
  }

  protected typeName(entity: string): string { return this.names.label(entity); }

  protected columnOf(name: string): ColumnField {
    const field = this.fieldOf(name);
    return (field && columnField(field)) ?? this.linked().get(name) ?? everyRecordColumns(this.lang).find(one => one.name === name)
      ?? { name, label: name.replaceAll('_', ' '), shape: { name } };
  }

  // ── a sentence ─────────────────────────────────────────────────────────
  async ask(): Promise<void> {
    const query = this.sentence().trim();
    if (!query || this.asking()) return;
    this.asking.set(true);
    this.declined.set(false);
    this.proposal.set(null);
    try {
      const outcome = await firstValueFrom(this.sdk.post<ParseOutcome>('/api/v1/actions/search.parse_filter/invoke', { body: { args: { query } } }));
      const filter = outcome.status === 'completed' && outcome.result?.status === 'parsed' ? outcome.result.filter : undefined;
      if (!filter?.entity) { this.declined.set(true); return; }
      const state = stateFromFilter(filter);
      const schema = await firstValueFrom(this.entities.getSchema(state.entity));
      const words = state.conditions.map(each => this.words.of(each, schema.fields.find(field => field.name === each.field)));
      this.proposal.set({ state, schema, words });
    } catch {
      this.declined.set(true);
    } finally {
      this.asking.set(false);
    }
  }

  async applyProposal(): Promise<void> {
    const proposal = this.proposal();
    if (!proposal) return;
    this.proposal.set(null);
    await this.take(proposal.state);
    this.changed.set(true);
  }

  // ── the result ─────────────────────────────────────────────────────────
  run(): void {
    if (!this.state().entity || this.running()) return;
    this.running.set(true);
    this.problem.set(null);
    this.sdk.post<RunAnswer>('/api/v1/query/run', { body: { spec: this.spec() } }).subscribe({
      next: answer => { this.running.set(false); this.result.set(this.readAnswer(answer)); },
      error: (e: ApiError) => { this.running.set(false); this.problem.set(this.lang.errorText(e)); },
    });
  }

  private readAnswer({ groups, items = [], next_cursor }: RunAnswer): Result {
    if (groups) return { columns: this.totalColumns(), rows: groups.map(({ keys, values }) => ({ ...keys, ...values })), more: false };
    const names = this.state().select.length ? this.state().select : Object.keys(items[0] ?? {}).filter(name => !isTechnical(name));
    return { columns: names.map(name => this.columnOf(name)), rows: items, more: !!next_cursor };
  }

  /** The columns of a table of totals: each group, then each figure. */
  private totalColumns(): ResultColumn[] {
    const { groups, aggregates } = totalsOf(this.state());
    const aliases = aliasesOf(aggregates);
    return [
      ...groups.map(({ field, bucket }): ResultColumn => {
        const column = this.columnOf(field);
        return bucket ? { ...column, say: value => this.period(value, bucket) } : column;
      }),
      ...aggregates.map(({ func, field }, i): ResultColumn => {
        const of = field ? this.columnOf(field) : null;
        const counts = func === 'count' || func === 'count_distinct';
        const label = this.lang.translate('queryBuilder.totalOf', {
          func: this.lang.translate(`queryBuilder.funcs.${func}`), field: of?.label ?? this.lang.translate('queryBuilder.records'),
        });
        return { name: aliases[i], label, shape: counts || !of ? { name: aliases[i], type: 'number' } : of.shape };
      }),
    ];
  }

  /** The stretch of time a group stands for, by its first day. */
  private period(value: unknown, bucket: DateBucket): string {
    const day = typeof value === 'string' ? value.slice(0, 10) : '';
    if (!day) return '';
    const [year, month] = day.split('-');
    switch (bucket) {
      case 'month': return this.format.month(day);
      case 'quarter': return this.lang.translate('queryBuilder.quarterOf', { quarter: Math.ceil(Number(month) / 3), year });
      case 'year': return year;
      default: return this.format.day(day);
    }
  }

  // ── saving ─────────────────────────────────────────────────────────────
  async save(): Promise<void> {
    if (!this.state().entity || this.saving() || this.locked()) return;
    this.problem.set(null);
    const id = this.id();
    const copied = this.query();
    const name = id ? '' : await this.dialog.prompt({
      title: this.lang.translate('queryBuilder.saveTitle'),
      label: this.lang.translate('queryBuilder.saveName'),
      value: copied ? this.lang.translate('queryPages.copyOf', { name: this.names.shipped(copied.name, copied.entity_logical_name) }) : '',
      confirmText: this.lang.translate('queryBuilder.save'),
    });
    if (name === null || (!id && !name.trim())) return;
    this.saving.set(true);
    try {
      const query_spec = this.spec();
      const query = await firstValueFrom(id ? this.api.updateQuery(id, { query_spec }) : this.api.createQuery({ name: name.trim(), query_spec }));
      this.query.set(query);
      this.changed.set(false);
      this.saved.set(true);
      if (!id) void this.router.navigate(['/xrm/admin/queries/builder'], { queryParams: { id: query.id }, replaceUrl: true });
    } catch (e) {
      this.problem.set(this.lang.errorText(e as ApiError));
    } finally {
      this.saving.set(false);
    }
  }

  private fieldOf(name: string): FieldSchema | undefined { return this.fields().find(field => field.name === name); }
  private shapeOf(name: string) {
    const field = this.fieldOf(name);
    return field && fieldShape(field);
  }

  private clock(): DayClock {
    return { today: this.format.today(), startOf: day => this.format.at(day).toISOString() };
  }
}
