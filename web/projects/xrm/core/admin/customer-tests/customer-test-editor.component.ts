import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, SdkService, TranslatePipe, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ComboComponent, type ComboOption, MenuComponent, PageHeaderComponent } from '@attome/base/ui';
import { BusinessRulesService } from '@attome/xrm/core/admin/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, map, of, switchMap } from 'rxjs';

import {
  ACTIONS, CHECK_KINDS, type CheckKind, type CustomerTest, type CustomerTestRunResult, ERROR_KINDS, FLOW_ENDS, type Held, NEW_CHECK, STEP_OPS, type StartRecord,
  type TestCheck, type TestDraft, type TestRecord, type TestStep, definitionOf, draftOf, freshName, missingIn, recordsOf,
} from './customer-test.model';
import { TestResultComponent } from './test-result.component';
import { TestValueComponent } from './test-value.component';

const TESTS = '/api/v1/admin/customer-tests';
type ListName = 'start' | 'steps' | 'checks';
interface Rows { start: StartRecord; steps: TestStep; checks: TestCheck }

/**
 * One customer test (Z15-T15): what it starts from, what it does and what
 * must hold afterwards, or the steps a person tries. The records of the test
 * carry names, so later rows choose them instead of repeating their type.
 */
@Component({
  selector: 'xrm-customer-test-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, MenuComponent, NgTemplateOutlet, PageHeaderComponent, TestResultComponent, TestValueComponent, TranslatePipe, TypePickerComponent],
  templateUrl: './customer-test-editor.component.html',
  styles: `
    .step { display: grid; gap: .5rem; padding-block: .75rem; }
    .step + .step { border-block-start: 1px solid var(--color-line); }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .line > :is(select, base-combo, xrm-type-picker, .inline-field) { flex: 1 1 12rem; inline-size: auto; min-inline-size: 0; }
    .inline-field > input { flex: 1; min-inline-size: 0; }
    .held { margin-inline-start: 1.5rem; justify-self: start; }
    .line.held { justify-self: stretch; }
  `,
})
export class CustomerTestEditorComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly rules = inject(BusinessRulesService);
  private readonly dialogs = inject(DialogService);
  private readonly destroyed = inject(DestroyRef);

  /** The test to change, or none to write a new one. */
  readonly test = input<CustomerTest | null>(null);
  readonly saved = output<CustomerTest>();
  readonly gone = output<void>();

  protected readonly ops = STEP_OPS;
  protected readonly kinds = CHECK_KINDS;
  protected readonly errors = ERROR_KINDS;
  protected readonly actions = ACTIONS;
  protected readonly ends = FLOW_ENDS;

  /** The test as it is kept, once it is. */
  protected readonly existing = linkedSignal(() => this.test());
  readonly draft = linkedSignal<TestDraft>(() => draftOf(this.test()));
  private readonly before$ = linkedSignal<TestDraft>(() => draftOf(this.test()));
  protected readonly fault = signal<string | null>(null);
  protected readonly result = signal<CustomerTestRunResult | null>(null);
  protected readonly kept = signal(false);
  protected readonly busy = signal(false);

  private readonly foundRoles = answerTo(() => 1, () => this.rules.staffRoles());
  protected readonly roles = computed<ComboOption[]>(() => (this.foundRoles.value() ?? []).map(({ name }) => ({ value: name, label: name })));
  private readonly foundFlows = answerTo(() => (this.draft().checks.some(({ kind }) => kind === 'flow') ? 1 : null), () =>
    this.sdk.getAllPages<{ logicalname: string; name: string; published_version: number | null }>('/api/v1/workflow/definitions'));
  protected readonly flows = computed<ComboOption[]>(() => (this.foundFlows.value() ?? []).filter(flow => flow.published_version !== null).map(flow => ({ value: flow.logicalname, label: flow.name })));

  constructor() { inject(UnsavedWork).watch(() => JSON.stringify(this.draft()) !== JSON.stringify(this.before$())); }

  protected set(part: Partial<TestDraft>): void {
    this.kept.set(false);
    this.draft.update(draft => ({ ...draft, ...part }));
  }

  protected put<L extends ListName>(list: L, at: number, part: Partial<Rows[L]>): void {
    this.set({ [list]: this.draft()[list].map((row, i) => (i === at ? { ...row, ...part } : row)) });
  }

  protected add(list: ListName): void {
    const row = { start: { entity: '', name: '', values: [] }, steps: { op: 'update', entity: '', name: '', values: [] }, checks: NEW_CHECK }[list];
    this.set({ [list]: [...this.draft()[list], row] });
  }

  protected take(list: ListName, at: number): void { this.set({ [list]: this.draft()[list].filter((_, i) => i !== at) }); }

  /** The records there are before a step, or (without one) after all of them. */
  protected before(step?: number): TestRecord[] { return recordsOf(this.draft(), step); }
  protected holds(records: readonly TestRecord[], name: string): boolean { return records.some(one => one.name === name); }

  /** A record of another type holds other fields; it gets a name, so that the rows below can choose it. */
  protected begin(at: number, { value, label }: ComboOption, list: 'start' | 'steps' = 'start'): void {
    const row = this.draft()[list][at];
    if (row.entity !== value) this.put(list, at, { entity: value, values: [], name: row.name || freshName(label, this.draft()) });
  }

  /** Another name for a record, also in every row that chose it. */
  protected rename(list: 'start' | 'steps', at: number, written: string): void {
    const old = this.draft()[list][at].name;
    const name = written.trim();
    const { start, steps, checks } = this.draft();
    const follow = <T extends StartRecord | TestCheck>(row: T): T => (old && row.name === old ? { ...row, name } : row);
    const held = <T extends StartRecord>(row: T): T => ({ ...row, values: row.values.map(one => (old && JSON.stringify(one.value) === JSON.stringify({ $ref: old }) ? { ...one, value: { $ref: name } } : one)) });
    this.set({ start: start.map(follow).map(held), steps: steps.map(follow).map(held), checks: checks.map(follow) });
    this.put(list, at, { name });
  }

  /** Chooses the record a step or a check is about; its type comes with it. */
  protected point(list: 'steps' | 'checks', at: number, name: string, records: readonly TestRecord[]): void {
    const entity = records.find(one => one.name === name)?.entity ?? '';
    const other = entity !== this.draft()[list][at].entity;
    if (list === 'steps') this.put('steps', at, { name, entity, ...(other ? { values: [] } : {}) });
    else this.put('checks', at, { name, entity, ...(other ? { field: '', value: null } : {}) });
  }

  protected ask(at: number, kind: CheckKind): void { this.put('checks', at, { ...NEW_CHECK, kind }); }
  protected reach(at: number, written: string): void { this.put('checks', at, { reaches: written.split(',').map(one => one.trim()).filter(Boolean) }); }

  /** Changes one of a record's values, adds one behind the last, or (`null`) takes one out. */
  protected hold(list: 'start' | 'steps', at: number, which: number, value: Held | null): void {
    const values = [...this.draft()[list][at].values];
    values.splice(which, 1, ...(value ? [value] : []));
    this.put(list, at, { values });
  }

  protected save(run = false): void {
    if (this.busy()) return;
    const draft = this.draft();
    const missing = missingIn(draft);
    this.result.set(null);
    this.fault.set(missing ? this.say(`missing.${missing}`) : null);
    if (missing) return;
    const body = { name: draft.name.trim(), description: draft.description.trim(), blocking: !draft.byHand && draft.blocking, live_safe: !draft.byHand && draft.nightly, definition: definitionOf(draft) };
    const existing = this.existing();
    const write: Observable<CustomerTest> = existing
      ? this.sdk.patch<CustomerTest>(`${TESTS}/${existing.id}`, { body, ifMatch: existing.row_version })
      : this.sdk.post<CustomerTest>(TESTS, { body });
    this.busy.set(true);
    write.pipe(
      switchMap(test => {
        this.existing.set(test);
        this.before$.set(draft);
        return run && test.is_active ? this.sdk.post<CustomerTestRunResult>(`${TESTS}/${test.id}/run`, { body: null }).pipe(map(result => ({ test, result }))) : of({ test, result: null });
      }),
      takeUntilDestroyed(this.destroyed),
    ).subscribe({
      next: ({ test, result }) => {
        this.busy.set(false);
        this.kept.set(true);
        this.result.set(result);
        this.saved.emit(test);
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  protected turn(test: CustomerTest): void {
    this.fault.set(null);
    this.sdk.patch<CustomerTest>(`${TESTS}/${test.id}`, { body: { is_active: !test.is_active }, ifMatch: test.row_version }).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: now => { this.existing.set(now); this.saved.emit(now); },
      error: (e: ApiError) => this.fail(e),
    });
  }

  protected async remove(test: CustomerTest): Promise<void> {
    if (!await this.dialogs.confirm({ message: this.say('deleteAsk', { name: test.name }), confirmText: this.say('delete'), variant: 'danger' })) return;
    this.fault.set(null);
    this.sdk.delete(`${TESTS}/${test.id}`).subscribe({
      next: () => { this.draft.set(this.before$()); this.gone.emit(); },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    this.fault.set(this.lang.errorText(e));
  }

  private say(key: string, args?: Record<string, string>): string { return this.lang.translate(`customerTestsPage.${key}`, args); }
}
