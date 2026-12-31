import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormControl, FormRecord, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption, MessageComponent, ModalComponent } from '@attome/base/ui';
import { ChoiceOptions, FieldSchema, pairedFields } from '@attome/xrm';
import { EntityService, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import type {
  BulkEditOp, BulkEditOperation, BulkEditPreview, BulkEditPreviewRecord, BulkEditRequest, BulkEditSubmitted, BulkOperationStatus,
} from '@attome/xrm/core/entity/data';
import { FieldInputComponent } from '@attome/xrm/core/entity/fields';
import { BulkJobRunner, isBulkTerminal } from '@attome/xrm/core/entity/shared';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

/**
 * A file belongs to one record, and nobody sets what is calculated. Taking a
 * record out of use has its own button, with its own question.
 */
const NOT_TOGETHER: ReadonlySet<string> = new Set(['file', 'image', 'formula', 'rollup']);

/** The fields that can be changed on many records at once, in form order. What a record is about takes two fields, so not that. Pure. */
export function bulkEditableFields(fields: readonly FieldSchema[]): FieldSchema[] {
  const paired = pairedFields(fields);
  return fields
    .filter(field => !NOT_TOGETHER.has(field.field_type) && !field.is_read_only && field.name !== 'is_active' && !paired.has(field.name))
    .sort((a, b) => a.sort_order - b.sort_order);
}

/** Whether a field is a multi-select choice. */
export function isMultiChoice(field: FieldSchema): boolean {
  return field.field_type === 'choice' && !!(field.options as ChoiceOptions | null)?.multi;
}

/** What can be done to a field, as the server checks it (`bulk_edit::check_operation`). Pure. */
export function opsFor(field: FieldSchema): BulkEditOp[] {
  const ops: BulkEditOp[] = ['set'];
  if (!field.is_required) ops.push('clear');
  if (isMultiChoice(field)) ops.push('add', 'remove');
  if (field.field_type === 'number' || field.field_type === 'currency') ops.push('increment');
  return ops;
}

/** One change being drafted: the field, what happens to it, and (unless it is emptied) with which value. */
export interface DraftOperation { attribute: string; op: BulkEditOp; value?: unknown }

/** What to ask the server for: the chosen records and the changes in order. Pure. */
export function buildEditRequest(ids: readonly string[], drafts: readonly DraftOperation[], quiet: boolean): BulkEditRequest {
  const operations: BulkEditOperation[] = drafts.map(({ attribute, op, value }) =>
    (op === 'clear' ? { attribute, op } : { attribute, op, value: op === 'increment' ? Number(value) : value ?? null }));
  return { ids: [...ids], operations, ...(quiet && { quiet }) };
}

/** One record a bulk edit did not change, and why. */
export interface BulkFailure {
  index: number;
  recordId: string | null;
  /** `conflict`: changed by someone after it was read; `failed`: refused. */
  reason: 'conflict' | 'failed';
  message: string;
}

interface ItemResultLike { index?: unknown; problem?: { code?: unknown; message?: unknown } | null }
interface ErrorEntryLike { index?: unknown; error?: unknown }

/**
 * The records an edit did not change, from the status's item results (with
 * `include_items`) or, failing those, its `errors` list; `recordIds` (the
 * edit's `record_ids`) names each item's record by its index.
 */
export function bulkFailures(status: unknown, recordIds: readonly string[]): BulkFailure[] {
  if (!status || typeof status !== 'object') return [];
  const record = (index: number) => recordIds[index] ?? null;
  const items = (status as { items?: unknown }).items;
  if (Array.isArray(items)) {
    return (items as ItemResultLike[]).flatMap(item => {
      if (!item?.problem || typeof item.index !== 'number') return [];
      const reason: BulkFailure['reason'] = item.problem.code === 'version_conflict' ? 'conflict' : 'failed';
      const message = typeof item.problem.message === 'string' ? item.problem.message : '';
      return [{ index: item.index, recordId: record(item.index), reason, message }];
    });
  }
  const errors = (status as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  return (errors as ErrorEntryLike[]).flatMap(entry => {
    if (typeof entry?.index !== 'number') return [];
    const message = typeof entry.error === 'string' ? entry.error : '';
    return [{ index: entry.index, recordId: record(entry.index), reason: 'failed' as const, message }];
  });
}

/** The person's own setting that holds saved bulk edits, by record type. */
export const BULK_ACTIONS_SETTING = 'records.bulk_actions';
/** Most saved bulk edits per record type (the setting's schema). */
export const MAX_SAVED_ACTIONS = 50;

/** A saved bulk edit that can be run again. */
export interface SavedBulkAction { name: string; operations: BulkEditOperation[] }

/** The saved bulk edits for `entity` in the setting's value, ignoring anything malformed. */
export function savedActionsFor(value: unknown, entity: string): SavedBulkAction[] {
  if (!value || typeof value !== 'object') return [];
  const list = (value as Record<string, unknown>)[entity];
  if (!Array.isArray(list)) return [];
  return list.filter((action): action is SavedBulkAction =>
    !!action && typeof action === 'object' && typeof (action as SavedBulkAction).name === 'string'
    && Array.isArray((action as SavedBulkAction).operations));
}

/** The setting's value with `action` saved for `entity`, replacing one of the same name. */
export function withSavedAction(value: unknown, entity: string, action: SavedBulkAction): Record<string, SavedBulkAction[]> {
  const all = value && typeof value === 'object' ? { ...(value as Record<string, SavedBulkAction[]>) } : {};
  const kept = savedActionsFor(value, entity).filter(each => each.name !== action.name);
  all[entity] = [action, ...kept].slice(0, MAX_SAVED_ACTIONS);
  return all;
}

/**
 * Changes the same fields on every chosen record (PROD-12, B5-T4). The
 * person says what changes, sees some of the records before and after, runs
 * it, and reads which were left as they were and why. It can be undone, and
 * kept under a name to be run again.
 */
@Component({
  selector: 'xrm-bulk-edit-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, FieldInputComponent, MessageComponent, ModalComponent, ReactiveFormsModule, RecordNameComponent, TranslatePipe],
  templateUrl: './bulk-edit-dialog.component.html',
  styles: `
    .change { display: grid; grid-template-columns: 11rem minmax(0, 1fr) auto; align-items: start; gap: .25rem .75rem; }
    .change > .icon-btn { margin-block-start: 1.5rem; }
    .change + .change { padding-block-start: 1rem; border-block-start: 1px solid var(--color-line); }
    @media (max-width: 720px) {
      .change { grid-template-columns: minmax(0, 1fr) auto; }
      .change > :nth-child(2) { grid-row: 2; grid-column: 1 / -1; }
    }
  `,
})
export class BulkEditDialogComponent {
  private readonly entities = inject(EntityService);
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(FieldText);
  private readonly jobs = inject(BulkJobRunner);

  readonly open = input.required<boolean>();
  readonly entityName = input.required<string>();
  readonly recordIds = input.required<readonly string[]>();

  readonly closed = output<void>();
  /** An edit, or its undo, ran. */
  readonly applied = output<void>();

  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly fields = signal<readonly FieldSchema[]>([]);
  readonly step = signal<'edit' | 'preview' | 'result'>('edit');
  /** The drafted changes, one per field; each value stands in `form` under the field's name. */
  readonly drafts = signal<readonly { attribute: string; op: BulkEditOp }[]>([]);
  /** B5-T3: run without flows, agents or notices to followers (needs `records.bulk_quiet`). */
  readonly quiet = signal(false);
  readonly preview = signal<BulkEditPreview | null>(null);
  readonly submitted = signal<BulkEditSubmitted | null>(null);
  readonly status = signal<BulkOperationStatus | null>(null);
  readonly undone = signal(false);
  readonly saved = signal<readonly SavedBulkAction[]>([]);
  readonly saveName = signal('');
  readonly kept = signal(false);

  protected form = new FormRecord<FormControl<unknown>>({});
  /** The setting's whole value as last read, so that keeping one edit leaves the others. */
  private savedValue: unknown = {};

  private readonly byName = computed(() => new Map(this.fields().map(field => [field.name, field])));
  protected readonly title = computed(() => this.counted('recordList.edit.title', this.recordIds().length));
  protected readonly addable = computed<ComboOption[]>(() => {
    const used = new Set(this.drafts().map(draft => draft.attribute));
    return this.fields().filter(field => !used.has(field.name)).map(field => ({ value: field.name, label: field.display_name || field.name }));
  });
  protected readonly failures = computed(() => bulkFailures(this.status(), this.submitted()?.record_ids ?? []));
  /** Longer than this page waits for. */
  protected readonly runsOn = computed(() => {
    const status = this.status();
    return !!status && !isBulkTerminal(status.status);
  });
  protected readonly canUndo = computed(() => !!this.submitted()?.undo.length && !this.undone() && !this.runsOn());

  /** What became of the edit, in one line. */
  protected readonly outcome = computed<{ tone: 'good' | 'info' | null; text: string }>(() => {
    const submitted = this.submitted();
    const status = this.status();
    if (submitted?.approval_request_id) return { tone: 'info', text: this.lang.translate('recordList.edit.awaitsApproval') };
    if (!submitted?.id || !status) return { tone: null, text: this.lang.translate('recordList.edit.nothing') };
    if (this.runsOn()) return { tone: 'info', text: this.lang.translate('recordList.edit.runsOn') };
    const values = { done: this.format.number(status.succeeded), total: this.format.number(status.total) };
    return { tone: status.succeeded ? 'good' : null, text: this.lang.translate(this.undone() ? 'recordList.edit.undone' : 'recordList.edit.done', values) };
  });
  protected readonly summary = computed(() => {
    const preview = this.preview();
    if (!preview) return '';
    const values = { count: preview.to_change, change: this.format.number(preview.to_change), matched: this.format.number(preview.matched) };
    return this.lang.translate(preview.unchanged ? 'recordList.edit.someChange' : 'recordList.edit.allChange', values);
  });

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.begin());
    });
  }

  protected close(): void {
    if (!this.busy()) this.closed.emit();
  }

  /** Drafts a change to one more field, starting with `op` when it fits, else with the first there is. */
  addOperation(name: string, op?: BulkEditOp, value?: unknown): void {
    const field = this.byName().get(name);
    if (!field || this.drafts().some(draft => draft.attribute === name)) return;
    const ops = opsFor(field);
    this.form.addControl(name, new FormControl<unknown>(
      value ?? (isMultiChoice(field) ? [] : null),
      field.is_required ? [Validators.required] : [],
    ));
    this.drafts.update(drafts => [...drafts, { attribute: name, op: op && ops.includes(op) ? op : ops[0] }]);
  }

  removeOperation(attribute: string): void {
    this.drafts.update(drafts => drafts.filter(draft => draft.attribute !== attribute));
    this.form.removeControl(attribute);
  }

  setOp(attribute: string, op: string): void {
    this.drafts.update(drafts => drafts.map(draft => (draft.attribute === attribute ? { ...draft, op: op as BulkEditOp } : draft)));
  }

  /** Shows what the edit would change; nothing is written yet. */
  async runPreview(): Promise<void> {
    const body = this.request();
    if (!body) return;
    await this.work(async () => {
      this.preview.set(await firstValueFrom(this.entities.bulkEditPreview(this.entityName(), body)));
      this.step.set('preview');
    });
  }

  /** Runs what was shown, and follows it to the end. */
  async apply(): Promise<void> {
    const body = this.request();
    if (!body) return;
    await this.work(async () => {
      const submitted = await firstValueFrom(this.entities.bulkEdit(this.entityName(), body));
      this.submitted.set(submitted);
      this.applied.emit();
      this.status.set(submitted.id ? await this.follow(submitted.id) : null);
      this.step.set('result');
    });
  }

  /** Puts the edit back; a record changed since is named and left as it is. */
  async undo(): Promise<void> {
    const undo = this.submitted()?.undo;
    if (!undo || !this.canUndo()) return;
    await this.work(async () => {
      const reverted = await firstValueFrom(this.entities.bulkEditUndo(this.entityName(), undo, this.quiet()));
      this.submitted.set({ ...reverted, undo: [] });
      this.undone.set(true);
      this.status.set(reverted.id ? await this.follow(reverted.id) : null);
      this.applied.emit();
    });
  }

  /** Keeps the drafted changes under a name in the person's settings. */
  async saveAction(): Promise<void> {
    const name = this.saveName().trim();
    const body = name ? this.request() : null;
    if (!body) return;
    const value = withSavedAction(this.savedValue, this.entityName(), { name, operations: body.operations });
    await this.work(async () => {
      await firstValueFrom(this.sdk.put(`/api/v1/settings/me/${BULK_ACTIONS_SETTING}`, { body: { value } }));
      this.savedValue = value;
      this.saved.set(value[this.entityName()] ?? []);
      this.saveName.set('');
      this.kept.set(true);
    });
  }

  /** Takes a kept edit's changes over, and shows what they would do. */
  useSaved(action: SavedBulkAction): void {
    this.empty();
    for (const { attribute, op, value } of action.operations) this.addOperation(attribute, op, value);
    void this.runPreview();
  }

  protected back(): void {
    this.error.set(null);
    this.step.set('edit');
  }

  protected why({ reason, message }: BulkFailure): string {
    return this.lang.translate(`recordList.edit.${reason === 'conflict' ? 'changedSince' : 'refused'}`, { message: this.lang.reasonText(message) });
  }

  protected fieldOf(name: string): FieldSchema | null { return this.byName().get(name) ?? null; }

  protected labelOf(name: string): string { return this.byName().get(name)?.display_name || name; }

  protected opsOf(name: string): BulkEditOp[] {
    const field = this.byName().get(name);
    return field ? opsFor(field) : ['set'];
  }

  /** The drafted fields a sample record changes, in draft order. */
  protected changedNames({ after }: BulkEditPreviewRecord): string[] {
    return this.drafts().map(draft => draft.attribute).filter(name => name in after);
  }

  protected shown(name: string, values: Readonly<Record<string, unknown>>): string {
    const field = this.byName().get(name);
    return this.words.of(values[name], field ? fieldShape(field) : { name }, values) || '—';
  }

  /** The edit as it stands, or null when a value it needs is missing; the field then says so. */
  private request(): BulkEditRequest | null {
    const drafts = this.drafts();
    if (!drafts.length || this.busy()) return null;
    const incomplete = drafts.filter(({ attribute, op }) => op !== 'clear' && this.form.get(attribute)?.invalid);
    for (const { attribute } of incomplete) this.form.get(attribute)?.markAsTouched();
    if (incomplete.length) return null;
    return buildEditRequest(this.recordIds(), drafts.map(draft => ({ ...draft, value: this.form.get(draft.attribute)?.value })), this.quiet());
  }

  private begin(): void {
    this.empty();
    this.step.set('edit');
    this.quiet.set(false);
    this.kept.set(false);
    this.saveName.set('');
    this.error.set(null);
    this.preview.set(null);
    this.submitted.set(null);
    this.status.set(null);
    this.undone.set(false);
    this.loadSaved();
    this.loading.set(true);
    this.entities.getSchema(this.entityName()).subscribe({
      next: schema => {
        this.fields.set(bulkEditableFields(schema.fields));
        this.loading.set(false);
      },
      error: (error: ApiError) => {
        this.fields.set([]);
        this.loading.set(false);
        this.error.set(this.lang.errorText(error));
      },
    });
  }

  private empty(): void {
    this.drafts.set([]);
    this.form = new FormRecord<FormControl<unknown>>({});
  }

  private follow(operation: string): Promise<BulkOperationStatus> {
    const entity = this.entityName();
    return firstValueFrom(this.jobs.poll(() => this.entities.bulkStatus(entity, operation, true), status => isBulkTerminal(status.status)));
  }

  private loadSaved(): void {
    this.saved.set([]);
    this.sdk.get<{ items?: { key: string; value: unknown }[] }>('/api/v1/settings/me').subscribe({
      next: settings => {
        this.savedValue = settings.items?.find(setting => setting.key === BULK_ACTIONS_SETTING)?.value ?? {};
        this.saved.set(savedActionsFor(this.savedValue, this.entityName()));
      },
      // Kept edits are a convenience: the rest works without them.
      error: () => undefined,
    });
  }

  private async work(act: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.kept.set(false);
    try {
      await act();
    } catch (error) {
      this.error.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  private counted(key: string, count: number): string { return this.lang.translate(key, { count, n: this.format.number(count) }); }
}
