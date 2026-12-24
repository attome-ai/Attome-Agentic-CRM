import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { AnyRecordPickerComponent, type RecordRef } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

import { CustomerTestEditorComponent } from './customer-test-editor.component';
import { type CustomerTest, type CustomerTestRunAll, type CustomerTestRunResult, isByHand } from './customer-test.model';
import { TestResultComponent } from './test-result.component';

const TESTS = '/api/v1/admin/customer-tests';

/**
 * Customer tests (Z15-T15): a builder's own checks of their configuration,
 * each with its latest result. `?id=` opens one, `?id=new` begins another. A
 * run is always rolled back: it never leaves records behind.
 */
@Component({
  selector: 'xrm-customer-test-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AnyRecordPickerComponent, CustomerTestEditorComponent, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent, RouterLink, RowActionsDirective,
    TestResultComponent, TranslatePipe,
  ],
  template: `
    @if (id(); as open) {
      @if (open === 'new' || test()) {
        <xrm-customer-test-editor [test]="test()" (saved)="saved($event)" (gone)="leave()" />
      } @else {
        <div class="page-stack">
          <base-page-header [heading]="'customerTestsPage.title' | translate" [crumb]="'customerTestsPage.title' | translate" crumbLink="/xrm/admin/customer-tests" />
          @if (one.error(); as text) { <base-message kind="error" [text]="text" (retry)="again()" /> } @else { <base-message kind="loading" /> }
        </div>
      }
    } @else {
      <section class="page-stack">
        <base-page-header [heading]="'customerTestsPage.title' | translate" [lead]="'customerTestsPage.intro' | translate">
          <base-menu testId="tests-menu" iconOnly icon="las la-ellipsis-h" align="end" [label]="'customerTestsPage.more' | translate">
            <button type="button" role="menuitem" data-testid="test-from-record" (click)="from.set(null); copying.set(true)">{{ 'customerTestsPage.fromRecord' | translate }}</button>
          </base-menu>
          <button type="button" class="btn" data-testid="run-all" [disabled]="busy() || !tests.value()?.length" (click)="runAll()">{{ 'customerTestsPage.runAll' | translate }}</button>
          <a class="btn-primary" data-testid="new-test" [routerLink]="[]" [queryParams]="{ id: 'new' }"><i class="las la-plus" aria-hidden="true"></i>{{ 'customerTestsPage.new' | translate }}</a>
        </base-page-header>

        @if (fault(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        @if (all(); as ran) {
          <p class="notice" data-testid="ran-all" [attr.data-tone]="ran.failed ? 'danger' : 'good'" role="status"><i [class]="ran.failed ? 'las la-exclamation-circle' : 'las la-check-circle'" aria-hidden="true"></i>{{ 'customerTestsPage.summary' | translate: { passed: format.number(ran.passed), failed: format.number(ran.failed) } }}</p>
        }
        @for (run of results(); track run.run_id) { <xrm-test-result [result]="run" /> }

        <base-data-table testId="customer-tests" sort="name" [columns]="columns()" [rows]="tests.value()" [error]="tests.error()" [label]="'customerTestsPage.title' | translate"
                         [emptyHeading]="'customerTestsPage.none' | translate" [emptyText]="'customerTestsPage.noneText' | translate" (retry)="again()">
          <ng-template [baseRowActions]="tests.value()" let-row>
            @if (row.is_active && !byHand(row)) { <button type="button" class="btn btn-sm" [attr.data-run]="row.id" [disabled]="busy()" (click)="run(row)">{{ 'customerTestsPage.run' | translate }}</button> }
          </ng-template>
        </base-data-table>
      </section>
    }

    <base-modal testId="from-record" [open]="copying()" [heading]="'customerTestsPage.fromRecordTitle' | translate" [lead]="'customerTestsPage.fromRecordHint' | translate" (closed)="copying.set(false)">
      <form id="from-record-form" class="field-stack" (submit)="$event.preventDefault(); fromRecord()">
        <div class="field"><label for="from-record-field">{{ 'customerTestsPage.record' | translate }}</label><xrm-any-record-picker inputId="from-record-field" required [(value)]="from" /></div>
      </form>
      @if (copyFault(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="copying.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="from-record-form" class="btn-primary" data-testid="from-record-go" [disabled]="busy() || !from()">{{ 'customerTestsPage.fromRecordCreate' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CustomerTestListComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly router = inject(Router);
  private readonly destroyed = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);
  protected readonly byHand = isByHand;

  /** The test that is open, or `new`. */
  readonly id = input<string>();
  private readonly turn = signal(0);
  protected readonly tests = answerTo(() => (this.id() ? null : { turn: this.turn() }), () => this.sdk.getAllPages<CustomerTest>(TESTS));
  /** The open test, as it was read or just kept. */
  private readonly held = signal<CustomerTest | null>(null);
  protected readonly one = answerTo(() => { const id = this.id(); return id && id !== 'new' && this.held()?.id !== id ? { id, turn: this.turn() } : null; }, ({ id }) => this.sdk.get<CustomerTest>(`${TESTS}/${id}`));
  protected readonly test = computed(() => [this.held(), this.one.value()].find(test => test && test.id === this.id()) ?? null);

  protected readonly fault = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly all = signal<CustomerTestRunAll | null>(null);
  /** The runs to tell about: the one that was asked for, or those of a run of all that failed. */
  protected readonly results = signal<readonly CustomerTestRunResult[]>([]);
  protected readonly copying = signal(false);
  protected readonly from = signal<RecordRef | null>(null);
  protected readonly copyFault = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<CustomerTest>[]>(() => [
    { key: 'name', label: this.say('name'), note: test => test.description, link: test => `/xrm/admin/customer-tests?id=${test.id}` },
    { key: 'runs', label: this.say('runs'), value: test => this.runs(test) },
    {
      key: 'state', label: this.say('lastResult'), kind: 'status',
      value: test => (!test.is_active ? this.say('off') : test.flaky_since ? this.say('flaky') : test.last_run_at ? (test.last_passed ? 'passed' : 'failed') : this.say('notRun')),
      tone: test => (!test.is_active || !test.last_run_at ? 'neutral' : test.flaky_since ? 'warning' : test.last_passed ? 'good' : 'danger'),
    },
    { key: 'last_run_at', label: this.say('lastRun'), kind: 'ago', wideOnly: true },
  ]);

  protected again(): void { this.turn.update(turn => turn + 1); }

  protected run(test: CustomerTest): void {
    this.start();
    this.sdk.post<CustomerTestRunResult>(`${TESTS}/${test.id}/run`, { body: null }).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: result => this.ended([result]),
      error: (e: ApiError) => this.fail(e),
    });
  }

  protected runAll(): void {
    this.start();
    this.sdk.post<CustomerTestRunAll>(`${TESTS}/run-all`, { body: null }).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: all => { this.all.set(all); this.ended(all.results.filter(({ passed }) => !passed)); },
      error: (e: ApiError) => this.fail(e),
    });
  }

  /** T7-T4: a test that makes this record again and checks that every field keeps its value. */
  protected fromRecord(): void {
    const from = this.from();
    if (!from || this.busy()) return;
    this.busy.set(true);
    this.copyFault.set(null);
    this.sdk.post<CustomerTest>(`${TESTS}/from-record`, { body: { entity: from.entity, record_id: from.id } }).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: test => { this.busy.set(false); this.copying.set(false); this.show(test, false); },
      error: (e: ApiError) => { this.busy.set(false); this.copyFault.set(this.lang.errorText(e)); },
    });
  }

  protected saved(test: CustomerTest): void { this.show(test, true); }
  protected leave(): void { void this.router.navigate([], { queryParams: {} }); }

  private show(test: CustomerTest, replaceUrl: boolean): void {
    this.held.set(test);
    if (this.id() !== test.id) void this.router.navigate([], { queryParams: { id: test.id }, replaceUrl });
  }

  private start(): void {
    this.busy.set(true);
    this.fault.set(null);
    this.all.set(null);
    this.results.set([]);
  }

  private ended(results: readonly CustomerTestRunResult[]): void {
    this.busy.set(false);
    this.results.set(results);
    this.again();
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    this.fault.set(this.lang.errorText(e));
  }

  /** When it is checked: by people, before publishing, every night, or only when somebody runs it. */
  private runs(test: CustomerTest): string {
    if (isByHand(test)) return this.say('when.byHand');
    const when = [...(test.blocking ? [this.say('when.publish')] : []), ...(test.live_safe ? [this.say('when.night')] : [])];
    return when.length ? this.format.list(when) : this.say('when.asked');
  }

  private say(key: string, args?: Record<string, string>): string { return this.lang.translate(`customerTestsPage.${key}`, args); }
}
