import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { type ApiError, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, ComboComponent, type ComboOption, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { EntityService, FieldNames } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { RECORD_ID, RECORD_VERSION, takesCells, tellsRecords } from './import-fields';
import { type ColumnRule, type ImportColumn, type ImportJob, ImportJobsService, type MatchMode } from './import-jobs.service';
import { ImportWords } from './import-words';

/** What becomes of a row whose record is here already: `new` never looks for one. */
const KNOWN = ['new', 'update', 'leave', 'only'] as const;
type Known = (typeof KNOWN)[number];
const MODES: Record<Known, MatchMode> = { new: 'create', update: 'upsert', leave: 'create', only: 'update' };
const TREATED: Record<MatchMode, Known> = { create: 'leave', upsert: 'update', update: 'only' };
/** The answers of a server without an assistant, or of one this person may not ask. */
const NO_ASSISTANT: readonly ApiError['kind'][] = ['unavailable', 'forbidden', 'not_found', 'feature_hidden'];

/** The second step of an import: which column fills which field, and what becomes of records that are here already. */
@Component({
  selector: 'xrm-import-columns',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, ComboComponent, DataTableComponent, TranslatePipe],
  template: `
    @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table rowKey="name" testId="import-columns" [columns]="columns()" [rows]="rows()" [error]="found.error() ?? schema.error()" (retry)="turn.set(turn() + 1)"
                     [label]="'imports.step.columns' | translate" [searchLabel]="'imports.findColumn' | translate">
      @if (open().length) {
        <button tableFilter type="button" class="btn" data-suggest [disabled]="busy()" (click)="suggest()"><i class="las la-magic" aria-hidden="true"></i>{{ 'imports.suggest' | translate }}</button>
      }
      <ng-template [baseCell]="rows()" column="field" let-row>
        @if (cutOf(row.name); as text) { <span class="cell-muted">{{ text }}</span> }
        @else {
          <base-combo [options]="options()" [value]="into()[row.name] ?? null" (valueChange)="send(row.name, $event)" [testId]="'into-' + row.name"
                      [label]="words.say('intoFor', { column: words.column(row.name) })" [placeholder]="'imports.leftOut' | translate" />
          @if (twice().has(into()[row.name] ?? '')) { <span class="field-error">{{ 'imports.twice' | translate }}</span> }
        }
      </ng-template>
    </base-data-table>
    @if (needed(); as names) { <p class="notice" data-tone="warning" data-needed><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'imports.needed' | translate: { fields: names } }}</p> }

    <form class="card field-stack" data-testid="import-options" (submit)="$event.preventDefault(); check()">
      <fieldset class="choice-cards">
        <legend>{{ 'imports.known' | translate }}</legend>
        @for (one of offered(); track one) {
          <label><input type="radio" name="import-known" [value]="one" [checked]="known() === one" (change)="known.set(one)" /><strong>{{ words.say('knownAs.' + one) }}</strong><span class="hint">{{ words.say('knownText.' + one) }}</span></label>
        }
      </fieldset>
      @if (known() !== 'new') {
        @if (byRecord()) { <p class="hint" data-by-record>{{ 'imports.byRecord' | translate }}</p> }
        @else {
          <fieldset class="field" data-by>
            <legend>{{ 'imports.by' | translate }}</legend>
            @for (name of telling(); track name) {
              <label class="checkbox-row"><input type="checkbox" [value]="name" [checked]="by().includes(name)" (change)="tell(name)" /><span>{{ words.field(type(), name) }}</span></label>
            } @empty { <p class="hint">{{ 'imports.byNone' | translate }}</p> }
            <span class="hint">{{ 'imports.byHint' | translate }}</span>
          </fieldset>
        }
      }
      <fieldset class="field">
        <legend>{{ 'imports.more' | translate }}</legend>
        @if (hasLinks()) { <label class="checkbox-row"><input type="checkbox" data-links [checked]="links()" (change)="links.set(!links())" /><span>{{ 'imports.links' | translate }}</span></label> }
        <label class="checkbox-row"><input type="checkbox" data-whole [checked]="whole()" (change)="whole.set(!whole())" /><span>{{ 'imports.whole' | translate }}</span></label>
        <label class="checkbox-row"><input type="checkbox" data-flows [checked]="flows()" (change)="flows.set(!flows())" /><span>{{ 'imports.flows' | translate }}</span></label>
      </fieldset>
      <div class="btn-row-inline">
        <button type="submit" class="btn btn-primary" data-check [disabled]="busy() || !ready()">{{ 'imports.check' | translate }}</button>
        <button type="button" class="btn" data-discard [disabled]="busy()" (click)="discard.emit()">{{ 'imports.discard' | translate }}</button>
      </div>
    </form>
  `,
  styles: ':host { display: contents; } base-combo { max-inline-size: 22rem; } fieldset.field { margin: 0; padding: 0; border: 0; }',
})
export class ImportColumnsComponent {
  private readonly service = inject(ImportJobsService);
  private readonly entities = inject(EntityService);
  private readonly names = inject(FieldNames);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(ImportWords);

  readonly job = input.required<ImportJob>();
  /** The rows are being checked, with these choices. */
  readonly checking = output<ImportJob>();
  readonly discard = output();

  protected readonly turn = signal(0);
  protected readonly type = computed(() => this.job().entity_logicalname);
  protected readonly found = answerTo(() => ({ type: this.type(), id: this.job().id, turn: this.turn() }), ({ type, id }) => this.service.columns(type, id));
  protected readonly schema = answerTo(() => ({ type: this.type(), turn: this.turn() }), ({ type }) => this.entities.getSchema(type));
  private readonly fields = computed(() => this.schema.value()?.fields.filter(takesCells) ?? []);
  protected readonly rows = computed(() => (this.schema.value() ? this.found.value()?.columns : undefined));

  /** The field each column goes into, by its heading; none for one that is left out. */
  protected readonly into = linkedSignal<Readonly<Record<string, string | null>>>(() =>
    Object.fromEntries((this.found.value()?.columns ?? []).map(({ name, suggested }) => [name, suggested])));
  private readonly filled = computed(() => Object.values(this.into()).filter(field => field !== null));
  /** The fields more than one column goes into. */
  protected readonly twice = computed(() => { const all = this.filled(); return new Set(all.filter((field, i) => all.indexOf(field) !== i)); });
  /** The columns that go nowhere so far. */
  protected readonly open = computed(() => (this.rows() ?? []).filter(({ name }) => !this.into()[name] && !this.cutOf(name)));

  protected readonly options = computed<ComboOption[]>(() => {
    const { words } = this;
    const fields = this.fields().map(field => ({ value: field.name, label: words.field(this.type(), field.name), note: words.kind(field.field_type) }));
    const isExport = this.found.value()?.columns.some(({ name }) => name === RECORD_VERSION);
    return [
      ...fields.sort((a, b) => a.label.localeCompare(b.label)),
      { value: RECORD_ID, label: words.say('recordId'), note: words.say('recordIdNote') },
      ...(isExport ? [{ value: RECORD_VERSION, label: words.say('version'), note: words.say('versionNote') }] : []),
    ];
  });

  /** The file names the record of every row. */
  protected readonly byRecord = computed(() => this.filled().includes(RECORD_ID));
  protected readonly offered = computed(() => (this.byRecord() ? KNOWN.filter(one => one !== 'new') : KNOWN));
  private readonly chosen = linkedSignal<Known>(() => { const { match_columns, match_mode } = this.job(); return match_columns.length ? TREATED[match_mode] : 'new'; });
  protected readonly known = linkedSignal<Known>(() => { const chosen = this.chosen(); return this.byRecord() && chosen === 'new' ? TREATED[this.job().match_mode] : chosen; });
  /** The fields of the file that can say which record a row is. */
  protected readonly telling = computed(() => this.fields().filter(field => tellsRecords(field) && this.filled().includes(field.name)).map(field => field.name));
  private readonly ticked = linkedSignal<readonly string[]>(() => this.job().match_columns);
  protected readonly by = computed(() => this.ticked().filter(name => this.telling().includes(name)));

  protected readonly hasLinks = computed(() => this.fields().some(field => field.field_type === 'lookup' && this.filled().includes(field.name)));
  protected readonly links = linkedSignal(() => this.job().mapping.ignore_missing_links ?? false);
  protected readonly whole = linkedSignal(() => this.job().all_or_nothing);
  protected readonly flows = linkedSignal(() => this.job().triggers_on);

  /** What a new record cannot do without and no column holds. */
  protected readonly needed = computed(() => {
    if (this.known() === 'only' || !this.rows()) return null;
    const names = this.fields().filter(field => field.is_required && !this.filled().includes(field.name)).map(field => this.words.field(this.type(), field.name));
    return names.length ? this.format.list(names) : null;
  });
  protected readonly ready = computed(() => this.filled().some(field => field !== RECORD_ID && field !== RECORD_VERSION) && !this.twice().size
    && (this.known() === 'new' || this.byRecord() || this.by().length > 0));

  protected readonly busy = signal(false);
  protected readonly said = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<ImportColumn>[]>(() => {
    const { words, format } = this;
    return [
      { key: 'name', label: words.say('column'), sortable: false, value: row => words.column(row.name) },
      { key: 'samples', label: words.say('examples'), sortable: false, value: row => (row.masked ? words.say('hidden') : row.samples.length ? format.list(row.samples) : null) },
      { key: 'field', label: words.say('goesInto'), sortable: false },
    ];
  });

  /** The words for a column a program cuts into several fields; empty for any other. */
  protected cutOf(name: string): string {
    const split = this.ruleOf(name)?.split;
    return split ? this.words.say('cut', { fields: this.format.list(split.targets.map(target => this.names.of(this.type(), target))) }) : '';
  }

  protected send(column: string, field: string | null): void {
    this.said.set(null);
    this.into.update(into => ({ ...into, [column]: field }));
  }

  protected tell(name: string): void { this.ticked.set(this.by().includes(name) ? this.by().filter(one => one !== name) : [...this.by(), name]); }

  /** Has the assistant look at the columns that go nowhere so far; what somebody chose stays. */
  protected async suggest(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.said.set(null);
    this.failed.set(null);
    try {
      const { result } = await firstValueFrom(this.service.suggest(this.job().id));
      const open = this.open().map(({ name }) => name);
      const free = new Set(this.fields().map(field => field.name).filter(name => !this.filled().includes(name)));
      const found: Record<string, string> = {};
      for (const { column, attribute } of result?.columns ?? []) {
        if (attribute && open.includes(column) && free.delete(attribute)) found[column] = attribute;
      }
      this.into.update(into => ({ ...into, ...found }));
      this.said.set(this.words.count('suggested', Object.keys(found).length));
    } catch (error) {
      this.failed.set(NO_ASSISTANT.includes((error as ApiError).kind) ? this.words.say('noAssistant') : this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async check(): Promise<void> {
    const job = this.job();
    if (this.busy() || !this.ready()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      const known = this.known();
      const changed = await firstValueFrom(this.service.change(this.type(), job.id, {
        mapping: { columns: this.rules(), lookups: job.mapping.lookups ?? {}, ignore_missing_links: this.links() },
        match_mode: MODES[known], match_columns: known === 'new' || this.byRecord() ? [] : [...this.by()], all_or_nothing: this.whole(), triggers_on: this.flows(),
      }));
      await firstValueFrom(this.service.run(this.type(), job.id, 'dry-run'));
      this.checking.emit(changed);
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }

  private ruleOf(column: string): ColumnRule | undefined { return this.job().mapping.columns?.find(rule => rule.source === column); }

  /** Every column with its field or left out, and what a program added: columns cut into several fields, values that come from no column. */
  private rules(): ColumnRule[] {
    const filled = this.filled();
    const columns = (this.found.value()?.columns ?? []).map(({ name }): ColumnRule => {
      const rule = this.ruleOf(name);
      const target = this.into()[name];
      return rule?.split ? rule : target ? { source: name, target } : { source: name, skip: true };
    });
    const constants = (this.job().mapping.columns ?? []).filter(rule => !rule.source && rule.target && !filled.includes(rule.target));
    return [...columns, ...constants];
  }
}
