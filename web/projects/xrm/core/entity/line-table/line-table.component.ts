import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input,
  runInInjectionContext, signal, untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { CurrencyService, LangService, LocalFormat, PRICE_DECIMALS, TranslatePipe } from '@attome/base';
import type { ApiError } from '@attome/base';
import { AmountComponent, MenuComponent, MessageComponent, parseAmount } from '@attome/base/ui';
import { choiceText } from '@attome/xrm';
import type { ChoiceOptions } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityRouteRegistry, EntityService, FieldText, RECORD_PAGE, entityFormRoute, refusalIn } from '@attome/xrm/core/entity/data';
import type { LineRecord, LineRules, LineRulesFactory, LineTotal, RecordValues, SaveStep, SavedWithRecord, StepsAnswer } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { fieldErrorsFromApiError, isEmptyFieldValue } from '@attome/xrm/core/entity/rules';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { EMPTY, Observable, Subscription, concat, defer, map, merge, of, switchMap, tap, timeout, timer } from 'rxjs';

import { columnsOf, dayIn } from './line-columns';
import type { LineTableColumn } from './line-columns';
import { LineItemComponent } from './line-item.component';
import type { LineItem } from './line-item.component';
import {
  isBlank, isChanged, keptSince, knownNow, newRow, refOf, stepsAgain, stepsOf, storedRow, typedIn, unknownNow,
} from './line-rows';
import type { LineList, LineRow } from './line-rows';
import { LineStore } from './line-store';

/** Milliseconds a person may pause while typing before the server is asked for a price. */
const PAUSE = 250;
/** How long it may take over the answer. Saving waits for it, though not for ever. */
const ANSWER = 10_000;
/** When to look again for the totals the server adds up after a save: at first, and then every so often, so many times. */
const TOTALS = { after: 1_500, every: 4_000, times: 3 };

/** One line as it is drawn. */
interface DrawnLine {
  readonly row: LineRow;
  /** Its values, with what the server fills in worked out while it is being changed. */
  readonly now: RecordValues;
  /** The empty one at the end, to type a new line in. */
  readonly blank: boolean;
}

/**
 * The lines of a document, on the document. At rest a table with its totals;
 * while the record is changed a box in every cell and an empty line at the
 * end. What is typed is saved with the record (`RECORD_PAGE`), all of it or
 * none. Prices and sums come from `rulesOf`, else from the rules of the
 * line's type (`EntityRouteOverride.lines`); other lines work without them.
 */
@Component({
  selector: 'xrm-line-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent, LineItemComponent, MenuComponent, MessageComponent, RecordNameComponent, RecordPickerComponent, RouterLink, TranslatePipe,
  ],
  templateUrl: './line-table.component.html',
  styleUrl: './line-table.component.css',
  host: { '(keydown.enter)': 'down($event)' },
})
export class LineTableComponent implements SavedWithRecord {
  private readonly store = inject(LineStore);
  private readonly entities = inject(EntityService);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly currencies = inject(CurrencyService);
  private readonly rights = inject(AccessService);
  private readonly names = inject(RecordNames);
  private readonly text = inject(FieldText);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly injector = inject(Injector);
  private readonly gone$ = inject(DestroyRef);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  /** The record page around it; there is none where a form is only designed. */
  private readonly page = (page => computed(() => page?.() ?? null))(inject(RECORD_PAGE, { optional: true }));

  readonly list = input.required<LineList>();
  /** The document; none while a new one is filled in. */
  readonly recordId = input<string | null>(null);
  /** What the lines are called, for somebody who hears the page. */
  readonly name = input('');
  /** The rules of these lines, from whoever draws them. */
  readonly rulesOf = input<LineRulesFactory | null>(null);

  // ── The columns ───────────────────────────────────────────────────────────

  private readonly schema = answerTo(() => ({ entity: this.list().entity, turn: this.turn() }), ({ entity }) => this.entities.getSchema(entity));
  private readonly document = computed<RecordValues>(() => this.page()?.recordValue() ?? {});
  /** Undefined until it is known whether the type has any. */
  private readonly ruled = signal<LineRules | null | undefined>(undefined);
  private readonly rules = computed(() => this.ruled() ?? null);
  protected readonly whole = computed(() => this.rules()?.whole ?? null);
  protected readonly columns = computed(() => {
    const schema = this.schema.value();
    return schema && this.ruled() !== undefined ? columnsOf(this.list(), schema, this.rules(), key => this.lang.translate(key)) : [];
  });
  private readonly currency = computed(() => { const code = this.document()['currency']; return typeof code === 'string' ? code : null; });
  protected readonly places = computed(() => this.currencies.decimals(this.currency()));

  // ── The lines ─────────────────────────────────────────────────────────────

  private readonly turn = signal(0);
  /** The lines as they are stored, in the order they stand on the screen. */
  private readonly stored = signal<readonly LineRow[]>([]);
  private readonly rows = signal<readonly LineRow[]>([]);
  /** The empty line at the end. It joins the others with the first thing typed in it. */
  private readonly blank = signal(newRow());
  /** Words are being typed that no line has taken yet. */
  protected readonly writing = signal(false);
  private readonly takenAway = computed(() => {
    const kept = new Set(this.rows().map(row => row.id));
    return this.stored().filter(row => !kept.has(row.id));
  });
  readonly changed = computed(() => this.writing() || this.takenAway().length > 0 || this.rows().some(isChanged) || !!this.whole()?.changed());

  /** What to read, and null while nothing should replace what is on the screen. */
  private readonly wanted = computed(() => {
    const [schema, id, rules, page] = [this.schema.value(), this.recordId(), this.ruled(), this.page()];
    if (!schema || !id || rules === undefined || this.changed() || page?.saving()) return null;
    const known = (name: string) => schema.fields.some(field => field.name === name);
    const fields = [...new Set([...this.list().fields, ...(rules?.reads ?? [])])].filter(known);
    const quiet = Object.entries(rules?.beside ?? {}).filter(([name]) => fields.includes(name)).map(([name, other]) => `${name}.${other}`);
    return { id, fields, quiet, version: page?.loadedVersion() ?? null, turn: this.turn() };
  }, { equal: sameThing });
  private had: ReturnType<typeof this.wanted> = null;
  private readonly loaded = signal(false);
  private readonly failure = signal<string | null>(null);
  protected readonly error = computed(() => this.schema.error() ?? this.failure());
  protected readonly waiting = computed(() =>
    !this.schema.value() || this.ruled() === undefined || (!!this.recordId() && !this.loaded() && !this.changed()));

  // ── What a person may do ──────────────────────────────────────────────────

  private readonly rightsKnown = toSignal(this.rights.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayRemove = computed(() => !!this.whole() || (this.rightsKnown() && this.rights.hasPrivilege(`${this.list().entity}.delete`)));
  private readonly editable = computed(() => !!this.list().editable && !!this.page() && !this.page()?.viewOnly());
  /** Why the lines no longer change, for somebody who is changing the record. */
  protected readonly closed = computed(() => this.editable() && !this.page()?.reading() ? this.rules()?.closed() ?? null : null);
  protected readonly typing = computed(() => this.editable() && !this.page()?.reading() && !this.rules()?.closed());
  /** Whoever draws the table asks what it can do before it has been given its list. */
  private readonly begun = signal(false);
  /** Reading the record, somebody may still start with a line. */
  readonly canAdd = computed(() => this.begun() && this.editable() && !!this.page()?.reading() && !this.rules()?.closed() && !this.waiting() && !this.error());

  // ── What is drawn ─────────────────────────────────────────────────────────

  protected readonly lines = computed<DrawnLine[]>(() => {
    const [rules, blank] = [this.rules(), this.blank()];
    const all = !!rules?.whole?.changed();
    return (this.typing() ? [...this.rows(), blank] : this.rows()).map(row => ({
      row, blank: row === blank,
      now: rules && (all || !row.id || isChanged(row)) ? { ...row.now, ...rules.workOut(row.now) } : row.now,
    }));
  });
  /** The version of the document whose totals the server still adds up. */
  private readonly adding = signal<number | null>(null);
  protected readonly totals = computed(() => {
    const names = this.list().totals ?? [];
    const lines = this.lines().filter(line => !line.blank).map(line => line.now);
    const worked = this.rules()?.totals(lines) ?? [];
    const stored = this.page()?.savedValues() ?? {};
    const live = this.typing() || this.adding() !== null;
    return names.flatMap(name => {
      const sum = worked.find(one => one.field === name);
      const amount = live ? sum?.amount : stored[name] ?? sum?.amount;
      if (!lines.length || isEmptyFieldValue(amount) || (sum?.optional && Number(amount) === 0)) return [];
      return [{ name, label: this.totalName(name, sum), amount: Number(amount), last: name === names.at(-1) }];
    });
  });

  /** The questions to the server that are on their way, by row. */
  private readonly questions = new Map<number, Subscription>();
  private looking: Subscription | null = null;

  constructor() {
    this.gone$.onDestroy(() => this.forgetQuestions());
    effect(() => { this.list(); untracked(() => this.begun.set(true)); });
    // What the lines' type knows about itself comes with the code of its module.
    effect(() => {
      const { entity } = this.list();
      const given = this.rulesOf();
      if (!given) this.registry.ensureLoaded(entity);
      if (!given && this.registry.isPending(entity)) return;
      const make = given ?? this.registry.get(entity)?.lines;
      untracked(() => this.ruled.set(make ? runInInjectionContext(this.injector, () => make(this.document)) : null));
    });
    effect(onCleanup => {
      const page = this.page();
      if (page) onCleanup(untracked(() => page.saveWith(this)));
    });
    effect(onCleanup => {
      const wanted = this.wanted();
      if (!wanted || sameThing(wanted, this.had)) return;
      const reading = untracked(() => this.whole()?.read(wanted.id).pipe(map(rowsOf)) ?? this.store.read(this.list(), wanted.id, wanted.fields, wanted.quiet)).subscribe({
        next: rows => {
          this.had = wanted;
          this.failure.set(null);
          this.show(rows);
        },
        error: (error: ApiError) => this.failure.set(this.lang.errorText(error)),
      });
      onCleanup(() => reading.unsubscribe());
    });
    // Another customer or currency has other prices.
    effect(() => {
      this.rules()?.known?.about();
      untracked(() => { for (const row of this.rows()) this.ask(row); });
    });
    effect(() => {
      const version = this.page()?.loadedVersion();
      untracked(() => { if (this.adding() !== null && this.adding() !== version) this.adding.set(null); });
    });
  }

  protected again(): void { this.turn.update(turn => turn + 1); }

  /** The lines as they were read. One that was on the screen keeps its place there. */
  private show(read: readonly LineRow[]): void {
    const keys = new Map(this.stored().map(row => [row.id, row.key]));
    const rows = read.map(row => ({ ...row, key: keys.get(row.id) ?? row.key }));
    this.stored.set(rows);
    this.rows.set(rows);
    this.loaded.set(true);
  }

  // ── Words ─────────────────────────────────────────────────────────────────

  protected shown(column: LineTableColumn, now: RecordValues): string {
    const own = column.own.text?.(now);
    if (own) return own;
    const value = column.own.value ? column.own.value(now) : now[column.name];
    if (column.money) return this.amount(value);
    return this.text.of(value, column.shape, { ...now, currency: this.currency() });
  }

  protected amount(value: unknown): string {
    if (isEmptyFieldValue(value)) return '';
    const places = this.places();
    return this.format.number(Number(value), { minimumFractionDigits: places, maximumFractionDigits: Math.max(places, PRICE_DECIMALS) });
  }

  protected sum(amount: number): string { return this.format.money(amount, this.currency(), true); }

  /** The words of a line that say something else than its product's name. */
  protected wordsOf(column: LineTableColumn, now: RecordValues): string {
    const words = column.words ? now[column.words] : null;
    if (typeof words !== 'string') return '';
    const name = this.names.record(column.target, this.link(column, now));
    return name === undefined || name?.trim() === words.trim() ? '' : words;
  }

  protected beside(column: LineTableColumn, now: RecordValues): string {
    const other = this.rules()?.beside?.[column.name];
    const value = other ? now[`${column.name}.${other}`] : null;
    return typeof value === 'string' ? value : '';
  }

  protected choices(column: LineTableColumn, now: RecordValues): readonly { value: string; label: string }[] {
    const chosen = this.textIn(now[column.name]);
    const nothing = { value: '', label: '' };
    const own = column.own.choices?.(now);
    if (own) return chosen ? own : [nothing, ...own];
    const options = column.field.options as ChoiceOptions | null;
    const label = (value: string) => ({ value, label: choiceText(value, options?.option_labels, this.lang.current()) });
    const all = options?.choices ?? [];
    // One that can no longer be chosen stays where it was chosen before.
    const offered = (chosen && !all.includes(chosen) ? [...all, chosen] : all).map(label);
    return column.required && chosen ? offered : [nothing, ...offered];
  }

  /** What is wrong with a line, and what the server could not fill in. */
  protected notes(row: LineRow): { wrong: boolean; text: string }[] {
    const said = (name: string, text: string) => {
      const label = this.columns().find(column => column.name === name || column.words === name)?.label;
      return label ? this.lang.translate('xrmLines.about', { field: label, text }) : text;
    };
    return [
      ...Object.entries(row.faults).map(([name, text]) => ({ wrong: true, text: said(name, text) })),
      ...Object.entries(row.missing).filter(([name]) => !(name in row.faults)).map(([name, code]) => ({ wrong: false, text: said(name, this.refusal(code)) })),
    ];
  }

  private refusal(code: string, message = ''): string {
    const key = `xrmForm.fieldError.${code}`;
    const text = this.lang.translate(key);
    return text === key ? message || this.lang.translate('xrmForm.fieldError.invalid') : text;
  }

  private totalName(name: string, sum: LineTotal | undefined): string {
    const label = sum?.label ? this.lang.translate(sum.label) : this.page()?.schema()?.fields.find(field => field.name === name)?.display_name ?? '';
    return typeof sum?.percent === 'number' ? `${label} ${this.format.percent(sum.percent / 100, 2)}` : label;
  }

  // ── Values for the boxes ──────────────────────────────────────────────────

  protected readonly dayIn = dayIn;
  protected link(column: LineTableColumn, now: RecordValues): string | null { const id = now[column.name]; return typeof id === 'string' && id ? id : null; }
  protected wordsIn(column: LineTableColumn, now: RecordValues): string | null { const words = column.words ? now[column.words] : null; return typeof words === 'string' && words ? words : null; }
  protected numberIn(value: unknown): number | null { return isEmptyFieldValue(value) ? null : Number(value); }
  protected textIn(value: unknown): string { return isEmptyFieldValue(value) ? '' : String(value); }
  protected isWrong(row: LineRow, column: LineTableColumn): boolean { return column.name in row.faults || (!!column.words && column.words in row.faults); }
  protected formOf(entity: string): string[] { return entityFormRoute(entity); }

  // ── Changing ──────────────────────────────────────────────────────────────

  /** Starts changing the record with a new line. */
  add(): void {
    this.page()?.edit();
    this.goTo(this.blank().key);
  }

  protected start(row: LineRow): void {
    this.page()?.edit();
    this.goTo(row.key);
  }

  private set(row: LineRow, values: RecordValues): void {
    const { begins, known } = this.rules() ?? {};
    const other = known ? values[known.field] : null;
    const another = !isEmptyFieldValue(other) && other !== row.now[known!.field];
    const next = typedIn(row, values, begins, another ? known!.fills : []);
    this.replace(next);
    if (another || known?.also.some(name => name in values)) this.ask(next);
  }

  /** What one box holds now. */
  protected put(row: LineRow, column: LineTableColumn, value: unknown): void { this.set(row, { [column.name]: value }); }

  protected takeItem(row: LineRow, column: LineTableColumn, item: LineItem): void {
    this.writing.set(false);
    this.set(row, { [column.name]: item.record, ...(column.words ? { [column.words]: item.words } : {}) });
  }

  protected remove(row: LineRow, at: number): void {
    if (this.page()?.reading()) this.page()?.edit();
    this.questions.get(row.key)?.unsubscribe();
    this.rows.update(rows => rows.filter(one => one.key !== row.key));
    // Whoever takes away several goes on from the same place.
    const next = this.lines()[at]?.row;
    if (next) this.goTo(next.key, '[data-remove]');
  }

  private replace(next: LineRow): void {
    if (next.key === this.blank().key) {
      if (isBlank(next)) return;
      this.rows.update(rows => [...rows, next]);
      this.blank.set(newRow());
    } else this.rows.update(rows => rows.map(row => row.key === next.key ? next : row));
  }

  /** Asks the server what it knows about a line, unless a person filled in all of that, or it is stored already. */
  private ask(row: LineRow): void {
    const known = this.rules()?.known;
    const before = this.questions.get(row.key);
    this.questions.delete(row.key);
    const open = !!known && !isEmptyFieldValue(row.now[known.field]) && !known.fills.every(name => row.typed.has(name));
    // The price of a stored line stays until it is about something else.
    if (open && !(row.id && row.now[known.field] === row.stored[known.field])) {
      const tell = (say: (row: LineRow) => LineRow) => this.rows.update(rows => rows.map(one => one.key === row.key ? say(one) : one));
      this.questions.set(row.key, timer(PAUSE).pipe(switchMap(() => known.ask(row.now).pipe(timeout(ANSWER)))).subscribe({
        next: answer => tell(one => knownNow(one, answer)),
        // What stands there was for fewer of them, or for somebody else. The
        // server fills it in when the line is saved, or says then what is missing.
        error: () => tell(one => unknownNow(one, known.fills)),
      }));
    }
    // Only now, so that whoever waits for the old answer finds the new question.
    before?.unsubscribe();
  }

  /** Ends once nothing is asked about any line. */
  private answered(): Observable<never> {
    const open = [...this.questions.values()].filter(question => !question.closed);
    if (!open.length) return EMPTY;
    const ended = open.map(question => new Observable<never>(waiting => { question.add(() => waiting.complete()); }));
    return concat(merge(...ended), defer(() => this.answered()));
  }

  /** Whether the server fills this field in, now or when the line is saved. Once it said that it cannot, only a new answer counts. */
  private serverFills(row: LineRow, name: string): boolean {
    const known = this.rules()?.known;
    if (!known?.fills.includes(name) || row.typed.has(name) || isEmptyFieldValue(row.now[known.field])) return false;
    return !row.missing[name] || this.questions.get(row.key)?.closed === false;
  }

  private forgetQuestions(): void {
    for (const question of this.questions.values()) question.unsubscribe();
    this.questions.clear();
  }

  /** Puts the cursor in a line, once it is drawn. */
  private goTo(key: number, what = ':is(input, select)'): void {
    afterNextRender(() => {
      const line = this.host.querySelector(`[data-key="${key}"]`);
      (line?.querySelector<HTMLElement>(what) ?? line?.querySelector<HTMLElement>(':is(input, select)'))?.focus();
    }, { injector: this.injector });
  }

  /** Enter goes to the same place in the next line; saving is Ctrl+S. */
  protected down(event: Event): void {
    if (event.defaultPrevented) return;
    const box = event.target as HTMLElement;
    if (!box.matches('input, select')) return;
    event.preventDefault();
    const field = box.closest('[data-field]')?.getAttribute('data-field');
    let line = box.closest('tr')?.nextElementSibling;
    while (line && !line.hasAttribute('data-key')) line = line.nextElementSibling;
    line?.querySelector<HTMLElement>(`[data-field="${field}"] :is(input, select)`)?.focus();
  }

  // ── Saving with the record ────────────────────────────────────────────────

  fits(): boolean {
    if (!this.typing()) return true;
    // What stands in the box somebody is typing in counts once the box is left.
    const box = document.activeElement;
    if (box instanceof HTMLElement && this.host.contains(box)) box.blur();
    // A line keeps its last number while its box holds something that is none, so only the box knows.
    const misread = new Set([...this.host.querySelectorAll<HTMLInputElement>('[data-box="number"] [aria-invalid="true"]')]
      .filter(one => parseAmount(one.value) === undefined)
      .map(one => `${one.closest('[data-key]')?.getAttribute('data-key')} ${one.closest('[data-field]')?.getAttribute('data-field')}`));
    let first: number | null = null;
    const checked = (row: LineRow): LineRow => {
      const faults = this.faultsOf(row, misread);
      if (Object.keys(faults).length) first ??= row.key;
      return { ...row, faults };
    };
    this.rows.update(rows => rows.map(checked));
    this.blank.update(checked);
    // What stands above the lines comes first.
    if (this.whole()?.fits() === false) return false;
    if (first !== null) this.goTo(first, '[aria-invalid="true"]');
    return first === null;
  }

  private faultsOf(row: LineRow, misread: ReadonlySet<string>): Record<string, string> {
    const faults: Record<string, string> = {};
    // A line nobody touched was good enough when it was stored.
    const asked = isChanged(row);
    for (const column of this.columns()) {
      const { name, words } = column;
      if (misread.has(`${row.key} ${name}`)) faults[name] = this.lang.translate('xrmLines.noNumber');
      else if (!asked || column.box === 'none' || column.own.counts?.(row.now) === false) continue;
      else if (words && isEmptyFieldValue(row.now[name]) && isEmptyFieldValue(row.now[words])) faults[name] = this.lang.translate('xrmLines.noItem');
      else if (!isEmptyFieldValue(row.now[name]) || this.serverFills(row, name)) continue;
      else if (row.missing[name]) faults[name] = this.refusal(row.missing[name]);
      else if (column.required) faults[name] = this.refusal('required');
    }
    return faults;
  }

  save(recordId: string): Observable<unknown> {
    // A price that is still on its way is for the line as it is now; the one on the screen may be for fewer of them.
    return concat(this.answered(), defer(() => this.send(recordId)));
  }

  private send(recordId: string): Observable<unknown> {
    const version = this.page()?.loadedVersion() ?? null;
    const whole = this.whole();
    if (whole) {
      const sent = this.rows().filter(row => row.id || !isBlank(row));
      return whole.save(recordId, sent.map(({ id, now }) => ({ id, values: now })), version).pipe(tap({
        next: lines => { this.tookAll(lines, sent); this.waitForTotals(version); },
        error: (error: ApiError) => this.mark(sent, error),
      }));
    }
    const [sent, gone] = [this.rows(), this.takenAway()];
    const groups = stepsOf(this.list(), recordId, sent, gone, values => this.withCurrency(values));
    return concat(...groups.map(steps => defer(() => this.sendSteps(recordId, steps)).pipe(tap(answer => this.took(answer, sent, gone))))).pipe(
      tap({ complete: () => { this.again(); this.waitForTotals(version); } }),
    );
  }

  /**
   * Stores one group of steps. A document that was just given another currency
   * or day has its lines changed by the server, which are then no longer the
   * version that was read: where nothing else happened to them, they go again.
   */
  private sendSteps(recordId: string, steps: readonly SaveStep[]): Observable<StepsAnswer> {
    return this.entities.saveTogether(steps).pipe(switchMap(answer => {
      if (refusalIn(answer)?.error.kind !== 'version_conflict') return of(answer);
      const typed = this.columns().filter(column => column.box !== 'none');
      const fields = typed.flatMap(column => column.words ? [column.name, column.words] : [column.name]);
      const amounts = new Set(typed.filter(column => column.field.field_type === 'currency').map(column => column.name));
      return this.store.read(this.list(), recordId, fields, []).pipe(switchMap(now => {
        const again = stepsAgain(steps, this.stored(), now, amounts, this.places());
        return again ? this.entities.saveTogether(again) : of(answer);
      }));
    }));
  }

  undo(): void {
    this.forgetQuestions();
    this.writing.set(false);
    this.whole()?.undo();
    this.rows.set(this.stored());
    this.blank.set(newRow());
    // A line somebody else changed is why a save may have been refused.
    if (this.recordId()) this.again();
  }

  /** Shows what was refused at the lines it names. `sent` are the rows in the order the server knows them by. */
  private mark(sent: readonly LineRow[], error: ApiError): void {
    const faults = new Map<number, Record<string, string>>();
    for (const [name, text] of fieldErrorsFromApiError(error, (code, message) => this.refusal(code, message))) {
      const [, at, field] = /^lines\[(\d+)\]\.(\w+)$/.exec(name) ?? [];
      const row = sent.at(Number(at));
      if (row && field) faults.set(row.key, { ...faults.get(row.key), [field]: text });
    }
    this.rows.update(rows => rows.map(row => ({ ...row, faults: faults.get(row.key) ?? row.faults })));
  }

  /** An amount is stored in its own currency: the document's. */
  private withCurrency(values: Record<string, unknown>): Record<string, unknown> {
    const code = this.currency();
    const amounts = this.columns().filter(column => column.field.field_type === 'currency' && !isEmptyFieldValue(values[column.name]));
    return code ? { ...values, ...Object.fromEntries(amounts.map(column => [`${column.name}_currency`, code])) } : values;
  }

  /** The rows as the server stored them, or what it refused; `sent` and `gone` are the rows as they went. */
  private took(answer: StepsAnswer, sent: readonly LineRow[], gone: readonly LineRow[]): void {
    const refusal = refusalIn(answer);
    if (refusal) {
      const known = fieldErrorsFromApiError(refusal.error, (code, message) => this.refusal(code, message));
      const faults = known.size ? Object.fromEntries(known) : { '': this.lang.errorText(refusal.error) };
      this.rows.update(rows => rows.map(row => refOf(row) === refusal.ref ? { ...row, faults } : row));
      throw refusal.error;
    }
    const answers = new Map(answer.results.map(result => [result.ref, result]));
    const done = new Map(sent.flatMap(row => {
      const body = answers.get(refOf(row))?.body;
      return body?.id && body.row_version !== undefined
        ? [[row.key, storedRow(body.id, body.row_version, { ...row.now, ...body.data }, row.key)] as const] : [];
    }));
    const taken = new Set(gone.filter(row => answers.has(refOf(row))).map(row => row.key));
    const before = new Set(this.stored().map(row => row.key));
    this.stored.update(stored => [
      ...stored.filter(row => !taken.has(row.key)).map(row => done.get(row.key) ?? row),
      ...[...done.values()].filter(row => !before.has(row.key)),
    ]);
    this.keep(sent, done);
  }

  /** The same for lines that are stored all together: they come back in the order they went. */
  private tookAll(lines: readonly LineRecord[], sent: readonly LineRow[]): void {
    const stored = lines.map(({ id, values }, at) => {
      const row = sent.find(one => one.id && one.id === id) ?? sent.slice(at, at + 1).find(one => !one.id);
      return storedRow(id ?? '', 0, values, row?.key);
    });
    this.stored.set(stored);
    this.keep(sent, new Map(stored.map(row => [row.key, row])));
  }

  /** Shows what is stored now, by row. What somebody typed in a line since it was sent stays, and is a change again. */
  private keep(sent: readonly LineRow[], stored: ReadonlyMap<number, LineRow>): void {
    const went = new Map(sent.map(row => [row.key, row]));
    this.rows.update(rows => [
      ...rows.filter(row => !isBlank(row)).map(row => {
        const [before, now] = [went.get(row.key), stored.get(row.key)];
        return before && now ? keptSince(before, row, now) : row;
      }),
      // A line somebody else added.
      ...[...stored.values()].filter(row => !went.has(row.key)),
    ]);
    this.loaded.set(true);
  }

  /**
   * The server adds the document up a moment after its lines are stored, which
   * is a new version of it. Until that is here the totals are the ones worked
   * out on this page.
   */
  private waitForTotals(version: number | null): void {
    this.adding.set(this.page()?.loadedVersion() ?? version);
    this.looking?.unsubscribe();
    let looked = 0;
    this.looking = timer(TOTALS.after, TOTALS.every).pipe(takeUntilDestroyed(this.gone$)).subscribe(() => {
      if (this.adding() === null || ++looked > TOTALS.times) {
        this.adding.set(null);
        this.looking?.unsubscribe();
      } else this.page()?.refresh();
    });
  }
}

/** Lines that were read all together, as rows. */
function rowsOf(lines: readonly LineRecord[]): LineRow[] { return lines.map(line => storedRow(line.id ?? '', 0, line.values)); }

/** Two questions that ask for the same. */
function sameThing(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
