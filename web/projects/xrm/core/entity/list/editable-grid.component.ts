import {
  ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, input, output, signal, viewChild,
} from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe, UnsavedWork, VersionConflictState } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ModalComponent } from '@attome/base/ui';
import { pairedFields, type ChoiceOptions, type EntityRecord, type EntitySchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ConflictChoices, ConflictDialogComponent } from '@attome/xrm/core/entity/kit';
import { fieldErrorsFromApiError } from '@attome/xrm/core/entity/rules';
import { choicesOf } from '@attome/xrm/core/entity/shared';
import { Observable, catchError, concatMap, from, map, of, toArray } from 'rxjs';
import { CellText } from './cell-text';
import { CellPos, GridColumn, changed, editorText, keyMove, parseCell, takesEdits } from './editable-grid.model';
import { CellIssue, RowIssues, rowIssues } from './grid-checks';
import { PastePlan, PastedCell, fillValues, parseTsv, planPaste } from './grid-paste';
import { EMPTY_STATE, GridState, History, isNewRow, newRow, record, undoLast, withValue } from './grid-undo';
import type { ListColumn } from './list-columns';
import { saveRow } from './save-row';

/** One row's outcome of a save. */
export interface RowSave {
  id: string;
  ok: boolean;
  error?: string;
}

/** How many pasted rows are shown before they fill the cells. */
export const PASTE_PREVIEW_ROWS = 5;
/** Cells that are written in; a letter typed on one starts it. */
const WRITTEN: ReadonlySet<string> = new Set(['text', 'number', 'currency']);

let grids = 0;

/**
 * The page's records as a spreadsheet (B6). A cell is edited in place: click
 * it and type, or press F2 or Enter. Arrows, Tab, Enter and Escape move and
 * commit as in a spreadsheet, with left and right swapped in Arabic. What
 * holds another record, a file or a formatted text is changed on the record.
 *
 * Nothing is saved until "Save": one write per changed row, naming the
 * version the change was made on, so a row somebody else changed in other
 * fields still saves and one changed in the same field is refused alone.
 * Every changed row is checked as the form checks it; a row with a mistake
 * waits while the others are saved. A block pasted from Excel is shown
 * before it fills the cells, and every step can be undone.
 */
@Component({
  selector: 'xrm-editable-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConflictDialogComponent, ModalComponent, TranslatePipe],
  templateUrl: './editable-grid.component.html',
  styleUrl: './editable-grid.component.css',
})
export class EditableGridComponent {
  private readonly entities = inject(EntityService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(CellText);

  readonly entityName = input.required<string>();
  readonly columns = input.required<readonly ListColumn[]>();
  readonly records = input.required<readonly EntityRecord[]>();
  /** The fields and rules the rows are checked with. */
  readonly schema = input<EntitySchema | null>(null);
  readonly canAdd = input(true);

  /** What became of each row, after a save. */
  readonly saved = output<RowSave[]>();
  readonly closed = output<void>();

  protected readonly gridId = `grid-${++grids}`;
  private readonly table = viewChild<ElementRef<HTMLElement>>('table');
  private readonly editor = viewChild<ElementRef<HTMLElement>>('editor');

  readonly active = signal<CellPos>({ row: 0, col: 0 });
  readonly editing = signal(false);
  readonly draft = signal('');
  readonly state = signal<GridState>(EMPTY_STATE);
  readonly history = signal<History>({ past: [] });
  readonly errors = signal<Record<string, string>>({});
  readonly saving = signal(false);
  readonly invalid = signal(false);
  readonly addingRow = signal(false);
  /** The paste that waits to be applied. */
  readonly pastePlan = signal<PastePlan | null>(null);
  /** The row a fill reaches, while it is dragged. */
  readonly fillTo = signal<number | null>(null);
  /** Per row, the fields the last save's refusal named. */
  readonly serverIssues = signal<Record<string, Record<string, string>>>({});
  /** Per row, what somebody else changed in the meantime. */
  readonly conflicts = signal<Record<string, VersionConflictState>>({});
  /** The row whose conflict is open. */
  readonly conflictRow = signal<string | null>(null);
  /** A row's version after its conflict was settled. */
  private readonly versions = signal<Record<string, number>>({});
  /** The rows as they were when their first change was made: a change is saved against that version, also from another page. */
  private readonly touched = new Map<string, EntityRecord>();
  /** Whether the editor's text is chosen when it opens, so that typing replaces it. */
  private replaces = true;
  private seq = 0;

  /** What each column takes. */
  readonly cells = computed<readonly GridColumn[]>(() => {
    const schema = this.schema();
    const fields = new Map((schema?.fields ?? []).map(field => [field.name, field]));
    const paired = pairedFields(schema?.fields ?? []);
    return this.columns().map(({ name, label, shape }) => {
      const field = fields.get(name);
      const several = !!(field?.options as Partial<ChoiceOptions> | null | undefined)?.multi;
      return {
        name, label, type: shape.type ?? 'text',
        locked: !!schema && (!field || !!field.is_read_only || several || paired.has(name)),
        choices: field && shape.type === 'choice' ? choicesOf(field, this.lang.current()) : undefined,
      };
    });
  });
  readonly pending = computed(() => this.state().pending);
  /** The page's records, then the rows added here. */
  readonly rows = computed(() => [...this.records(), ...this.state().added]);
  readonly changedIds = computed(() => [...new Set([...Object.keys(this.pending()), ...this.state().added.map(row => row.id)])]);
  readonly changedRows = computed(() => this.changedIds().length);
  readonly canUndo = computed(() => this.history().past.length > 0);

  /** The mistakes of every changed or added row, by row. */
  readonly issues = computed<Record<string, RowIssues>>(() => {
    const schema = this.schema();
    if (!schema) return {};
    const pending = this.pending();
    const found = this.changedIds().map(id => {
      const row = this.rowOf(id);
      return [id, row ? rowIssues(schema.fields, schema.business_rules ?? [], row.data, pending[id] ?? {}, isNewRow(id)) : {}] as const;
    });
    return Object.fromEntries(found.filter(([, issues]) => Object.keys(issues).length));
  });
  /** Rows that wait until their mistake is put right. */
  readonly heldRows = computed(() => Object.keys(this.issues()).length);
  readonly openConflict = computed(() => {
    const id = this.conflictRow();
    const details = id ? this.conflicts()[id] : undefined;
    return id && details ? { id, details, mine: this.pending()[id] ?? {} } : null;
  });

  /** The columns a paste fills, in pasted order. */
  readonly pasteColumns = computed(() => [...new Set((this.pastePlan()?.targets ?? []).filter(target => target >= 0))]);
  readonly pasteRows = computed(() => {
    const byRow = new Map<number, Map<number, PastedCell>>();
    for (const cell of this.pastePlan()?.cells ?? []) byRow.set(cell.row, (byRow.get(cell.row) ?? new Map()).set(cell.col, cell));
    return [...byRow].slice(0, PASTE_PREVIEW_ROWS).map(([row, cells]) => ({ row, cells: this.pasteColumns().map(col => cells.get(col) ?? null) }));
  });
  readonly pasteValid = computed(() => this.pastePlan()?.cells.filter(cell => !cell.error).length ?? 0);
  /** What a paste would do, in sentences. */
  protected readonly pasteWords = computed(() => {
    const plan = this.pastePlan();
    if (!plan) return '';
    const refused = plan.cells.length - this.pasteValid();
    return [
      this.lang.translate(plan.byHeader ? 'recordList.grid.paste.byHeading' : 'recordList.grid.paste.byPlace'),
      this.counted('recordList.grid.paste.fills', this.pasteValid()),
      refused ? this.counted('recordList.grid.paste.refused', refused) : '',
      plan.overflowRows ? this.counted('recordList.grid.paste.tooMany', plan.overflowRows) : '',
      plan.unmatched.length ? this.lang.translate('recordList.grid.paste.unknown', { headings: this.format.list(plan.unmatched) }) : '',
    ].filter(Boolean).join(' ');
  });

  protected readonly summary = computed(() => this.counted('recordList.grid.changed', this.changedRows()));
  protected readonly held = computed(() => (this.heldRows() ? this.counted('recordList.grid.held', this.heldRows()) : ''));

  constructor() {
    inject(UnsavedWork).watch(() => this.changedRows() > 0);
    // The editor takes the keyboard when it opens; the active cell stays in sight.
    afterRenderEffect(() => {
      const editor = this.editor()?.nativeElement;
      if (editor) {
        editor.focus();
        if (this.replaces && editor instanceof HTMLInputElement && editor.type === 'text') editor.select();
      }
    });
    afterRenderEffect(() => {
      const { row, col } = this.active();
      this.table()?.nativeElement.querySelector(`[data-cell="${row}:${col}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }

  /** Back to the list; changes that are not saved are asked about first. */
  async close(): Promise<void> {
    if (this.changedRows()) {
      const sure = await this.dialogs.confirm({
        title: this.lang.translate('xrmForm.discardAsk'), message: this.summary(), confirmText: this.lang.translate('xrmForm.discard'), variant: 'danger',
      });
      if (!sure) return;
    }
    this.discardAll();
    this.closed.emit();
  }

  /** What is wrong with a cell, in the reader's language. */
  cellIssue(row: EntityRecord, name: string): string | null {
    const issue = this.issues()[row.id]?.[name];
    return this.serverIssues()[row.id]?.[name] ?? (issue ? this.wordsOf(issue) : null);
  }

  /** What is wrong with fields the grid does not show. */
  hiddenIssues(row: EntityRecord): string[] {
    const shown = new Set(this.columns().map(column => column.name));
    const label = (name: string) => this.schema()?.fields.find(field => field.name === name)?.display_name ?? name;
    return Object.entries(this.issues()[row.id] ?? {})
      .filter(([name]) => !shown.has(name))
      .map(([name, issue]) => `${label(name)}: ${this.wordsOf(issue)}`);
  }

  protected takes(col: number): boolean { return takesEdits(this.cells()[col]); }

  protected isNew(row: EntityRecord): boolean { return isNewRow(row.id); }

  protected isPending(row: EntityRecord, name: string): boolean {
    return name in (this.pending()[row.id] ?? {});
  }

  value(row: EntityRecord, name: string): unknown {
    const changes = this.pending()[row.id];
    return changes && name in changes ? changes[name] : row.data[name];
  }

  display(row: EntityRecord, column: ListColumn): string {
    const changes = this.pending()[row.id];
    return this.words.of(changes ? { ...row, data: { ...row.data, ...changes } } : row, column);
  }

  protected inFill(row: number, col: number): boolean {
    const to = this.fillTo();
    const at = this.active();
    return to !== null && col === at.col && row > at.row && row <= to;
  }

  select(row: number, col: number): void {
    const at = this.active();
    if (at.row === row && at.col === col) return;
    if (this.editing() && !this.commit()) return;
    this.active.set({ row, col });
  }

  /** Opens the active cell's editor, with its value or with the letter that was typed over it. */
  startEdit(typed?: string): void {
    const { row, col } = this.active();
    const record = this.rows()[row];
    const cell = this.cells()[col];
    if (!record || !takesEdits(cell)) return;
    this.replaces = typed === undefined;
    this.draft.set(typed ?? editorText(cell.type, this.value(record, cell.name), this.format));
    this.invalid.set(false);
    this.editing.set(true);
  }

  /** Keeps what the editor holds; `false` when that is no value of the column. */
  commit(): boolean {
    const { row, col } = this.active();
    const record = this.rows()[row];
    const cell = this.cells()[col];
    if (record && takesEdits(cell)) {
      const next = parseCell(cell.type, this.draft(), this.format);
      if (next === undefined) {
        this.invalid.set(true);
        return false;
      }
      this.apply(state => this.setCell(state, record, cell.name, next));
    }
    this.stopEditing();
    return true;
  }

  protected onKey(event: KeyboardEvent): void {
    if ((event.target as HTMLElement | null)?.closest?.('button')) return;
    const command = event.ctrlKey || event.metaKey;
    if (!this.editing() && this.shortcut(event.key, command)) {
      event.preventDefault();
      return;
    }
    if (command && !this.editing()) return;
    const move = keyMove(event.key, event.shiftKey, this.editing(), this.active(), this.rows().length, this.columns().length, this.lang.isRtl());
    if (!move) return;
    event.preventDefault();
    if (move.kind === 'edit') this.startEdit();
    else if (move.kind === 'cancel') this.stopEditing();
    else if (move.kind === 'move' || this.commit()) this.active.set(move.to);
  }

  /** The keys that change a cell without opening it, and the letters that open it. */
  private shortcut(key: string, command: boolean): boolean {
    const { row, col } = this.active();
    const record = this.rows()[row];
    const cell = this.cells()[col];
    if (command) {
      if (key.toLowerCase() === 'd') this.fillFromAbove();
      else if (key.toLowerCase() === 'z') this.undo();
      else return false;
      return true;
    }
    if (!record || !takesEdits(cell)) return false;
    if (key === 'Delete' || key === 'Backspace') this.apply(state => this.setCell(state, record, cell.name, null));
    else if (key === ' ' && cell.type === 'bool') this.apply(state => this.setCell(state, record, cell.name, this.value(record, cell.name) !== true));
    else if (key.length === 1 && WRITTEN.has(cell.type)) this.startEdit(key);
    else return false;
    return true;
  }

  protected onDraft(event: Event): void {
    const field = event.target as HTMLInputElement | HTMLSelectElement;
    this.draft.set(field instanceof HTMLInputElement && field.type === 'checkbox' ? String(field.checked) : field.value);
  }

  protected onPaste(event: ClipboardEvent): void {
    if (this.editing()) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!text.trim()) return;
    event.preventDefault();
    this.previewPaste(text);
  }

  previewPaste(text: string): void {
    this.pastePlan.set(planPaste(parseTsv(text), this.cells(), this.active(), this.rows().length, this.format));
  }

  /** Fills the cells whose value fits; the others stay as they were. */
  applyPaste(): void {
    const plan = this.pastePlan();
    if (!plan) return;
    const rows = this.rows();
    this.apply(state => plan.cells.filter(cell => !cell.error)
      .reduce((next, cell) => this.setCell(next, rows[cell.row], this.cells()[cell.col].name, cell.value), state));
    this.pastePlan.set(null);
  }

  /** Dragging the active cell's corner copies it down; with Ctrl held it goes on with the series. */
  protected startFill(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const series = event.ctrlKey || event.metaKey;
    this.fillTo.set(this.active().row);
    window.addEventListener('mouseup', () => {
      const to = this.fillTo();
      this.fillTo.set(null);
      if (to !== null) this.fill(to, series);
    }, { once: true });
  }

  protected extendFill(row: number): void {
    if (this.fillTo() !== null) this.fillTo.set(Math.max(this.active().row, row));
  }

  /** Fills the active cell's column down to row `to`: a copy, or with `series` the step from the cell above. */
  fill(to: number, series: boolean): void {
    const { row, col } = this.active();
    const rows = this.rows();
    const cell = this.cells()[col];
    if (!takesEdits(cell) || to <= row) return;
    const source = (series && row > 0 ? [rows[row - 1], rows[row]] : [rows[row]]).map(each => this.value(each, cell.name));
    const values = fillValues(source, cell.type, Math.min(to, rows.length - 1) - row);
    this.apply(state => values.reduce<GridState>((next, value, i) => this.setCell(next, rows[row + 1 + i], cell.name, value), state));
  }

  /** The active cell takes the value of the one above it. */
  private fillFromAbove(): void {
    const { row, col } = this.active();
    const cell = this.cells()[col];
    const rows = this.rows();
    if (row === 0 || !takesEdits(cell)) return;
    const above = this.value(rows[row - 1], cell.name);
    this.apply(state => this.setCell(state, rows[row], cell.name, above));
  }

  /** Adds a row with what a new record starts with; it is made when the grid is saved. */
  addRow(): void {
    if (this.addingRow()) return;
    this.addingRow.set(true);
    this.entities.newDefaults(this.entityName()).pipe(catchError(() => of({}))).subscribe(defaults => {
      this.addingRow.set(false);
      const row = newRow(++this.seq, defaults);
      this.apply(state => ({ ...state, added: [...state.added, row] }));
      this.active.set({ row: this.rows().length - 1, col: 0 });
      this.table()?.nativeElement.focus({ preventScroll: true });
    });
  }

  /** Takes back the last edit, paste, fill or added row. */
  undo(): void {
    const back = undoLast(this.history());
    if (!back) return;
    this.state.set(back.state);
    this.history.set(back.history);
    this.editing.set(false);
    this.clampActive();
  }

  /** Takes back everything that is not saved. */
  discardAll(): void {
    this.state.set(EMPTY_STATE);
    this.history.set({ past: [] });
    this.errors.set({});
    this.serverIssues.set({});
    this.conflicts.set({});
    this.touched.clear();
    this.editing.set(false);
    this.pastePlan.set(null);
    this.clampActive();
  }

  /** Saves every changed row that has no mistake, one after another. */
  saveAll(): void {
    if (this.editing() && !this.commit()) return;
    const held = this.issues();
    this.saveRows(this.changedIds().filter(id => !held[id]));
  }

  private saveRows(ids: readonly string[]): void {
    if (!ids.length || this.saving()) return;
    this.saving.set(true);
    const refusals = new Map<string, ApiError>();
    from(ids).pipe(
      concatMap(id => this.write(id).pipe(
        map((): RowSave => ({ id, ok: true })),
        catchError((error: ApiError) => {
          refusals.set(id, error);
          return of<RowSave>({ id, ok: false, error: error.kind === 'version_conflict' ? this.lang.translate('recordList.grid.conflict') : this.lang.errorText(error) });
        }),
      )),
      toArray(),
    ).subscribe(outcomes => {
      this.saving.set(false);
      this.settle(outcomes, refusals);
      this.saved.emit(outcomes);
    });
  }

  private write(id: string): Observable<unknown> {
    const row = this.rowOf(id);
    const changes = this.pending()[id] ?? {};
    if (!row || isNewRow(id)) return this.entities.create(this.entityName(), { ...row?.data, ...changes });
    return saveRow(this.entities, this.entityName(), { id, row_version: this.versions()[id] ?? row.row_version }, changes, true);
  }

  /** What was saved is no change any more; what was refused keeps its changes and says why. */
  private settle(outcomes: readonly RowSave[], refusals: ReadonlyMap<string, ApiError>): void {
    const done = new Set(outcomes.map(outcome => outcome.id));
    const good = new Set(outcomes.filter(outcome => outcome.ok).map(outcome => outcome.id));
    for (const id of good) this.touched.delete(id);
    this.state.update(state => ({
      pending: Object.fromEntries(Object.entries(state.pending).filter(([id]) => !good.has(id))),
      added: state.added.filter(row => !good.has(row.id)),
    }));
    if (good.size) this.history.set({ past: [] });
    const others = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => !done.has(id)));
    const failed = outcomes.filter(outcome => !outcome.ok);
    this.errors.update(all => ({ ...others(all), ...Object.fromEntries(failed.map(({ id, error }) => [id, error ?? ''])) }));
    this.serverIssues.update(all => ({
      ...others(all), ...Object.fromEntries(failed.map(({ id }) => [id, Object.fromEntries(fieldErrorsFromApiError(refusals.get(id)))])),
    }));
    this.conflicts.update(all => ({
      ...others(all),
      ...Object.fromEntries(failed.flatMap(({ id }) => {
        const details = refusals.get(id)?.versionConflict;
        return details ? [[id, details]] : [];
      })),
    }));
    this.clampActive();
  }

  /** Settles a row's conflict: the newer version is the base now, without the fields the other person keeps, and the row is saved again. */
  resolveConflict(choices: ConflictChoices): void {
    const open = this.openConflict();
    if (!open) return;
    const kept = Object.fromEntries(Object.entries(this.pending()[open.id] ?? {}).filter(([name]) => choices[name] !== 'theirs'));
    this.versions.update(versions => ({ ...versions, [open.id]: open.details.currentVersion }));
    this.state.update(state => {
      const { [open.id]: _settled, ...pending } = state.pending;
      return { ...state, pending: Object.keys(kept).length ? { ...pending, [open.id]: kept } : pending };
    });
    this.conflictRow.set(null);
    if (this.pending()[open.id]) this.saveRows([open.id]);
    else this.errors.update(all => Object.fromEntries(Object.entries(all).filter(([id]) => id !== open.id)));
  }

  /** Applies one step and remembers the state before it; a step that changes nothing is none. */
  private apply(change: (state: GridState) => GridState): void {
    const before = this.state();
    const after = change(before);
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    this.history.update(history => record(history, before));
    this.state.set(after);
  }

  private setCell(state: GridState, row: EntityRecord, name: string, next: unknown): GridState {
    if (!state.pending[row.id]) this.touched.set(row.id, row);
    return withValue(state, row.id, name, next, row.data[name], (a, b) => !changed(a, b));
  }

  /** A row as its changes were made on it. */
  private rowOf(id: string): EntityRecord | undefined {
    return this.touched.get(id) ?? this.rows().find(row => row.id === id);
  }

  private stopEditing(): void {
    if (!this.editing()) return;
    this.editing.set(false);
    this.invalid.set(false);
    this.table()?.nativeElement.focus({ preventScroll: true });
  }

  private clampActive(): void {
    const last = Math.max(0, this.rows().length - 1);
    if (this.active().row > last) this.active.update(at => ({ ...at, row: last }));
  }

  private wordsOf(issue: CellIssue): string { return issue.text?.trim() || this.lang.translate(issue.key, issue.params); }

  private counted(key: string, count: number): string { return this.lang.translate(key, { count, n: this.format.number(count) }); }
}
