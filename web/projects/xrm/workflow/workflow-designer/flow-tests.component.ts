import { ChangeDetectionStrategy, Component, computed, inject, input, model, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, pageWork } from '@attome/base/ui';

import { type FlowCoverage, WorkflowAdminService } from '../services/workflow-admin.service';

/** Runs the tests that are kept for a flow against this version of it: which ones hold, and which steps none of them reaches. */
@Component({
  selector: 'xrm-flow-tests',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, RouterLink, TranslatePipe],
  host: { class: 'field-stack', 'data-testid': 'flow-tests' },
  template: `
    @if (work.failed(); as error) {
      <base-message kind="error" [text]="error" (retry)="run()" />
    } @else if (coverage(); as all) {
      @if (all.tests.length) {
        <ul class="row-list">
          @for (test of all.tests; track test.id) {
            <li [attr.data-test]="test.id"><span class="row-text"><span dir="auto">{{ test.name }}</span>@for (fault of test.failures; track $index) { <span class="field-error" dir="auto">{{ fault }}</span> }</span>
              <span class="badge" [attr.data-tone]="test.passed ? 'good' : 'danger'">{{ (test.passed ? 'flowDesigner.tests.holds' : 'flowDesigner.tests.fails') | translate }}</span></li>
          }
        </ul>
        <p data-testid="tests-reach">{{ 'flowDesigner.tests.reach' | translate: reach() }}</p>
        @if (missed().length) {
          <div class="btn-row-inline"><span class="muted">{{ 'flowDesigner.tests.missed' | translate }}</span>
            @for (step of missed(); track step.id) { <button type="button" class="btn-text" dir="auto" [attr.data-step]="step.id" (click)="picked.emit(step.id)">{{ step.name }}</button> }</div>
        }
      } @else { <p class="muted" data-testid="tests-none">{{ 'flowDesigner.tests.none' | translate }}</p> }
      <div class="btn-row-inline">
        <button type="button" class="btn" data-testid="tests-again" [disabled]="work.busy()" (click)="run()">{{ 'flowDesigner.tests.again' | translate }}</button>
        <a class="btn" routerLink="/xrm/admin/customer-tests">{{ 'flowRuns.openTests' | translate }}</a>
      </div>
    } @else { <div><button type="button" class="btn-primary" data-testid="tests-run" [disabled]="work.busy()" (click)="run()">{{ 'flowDesigner.tests.run' | translate }}</button></div> }
  `,
  styles: 'p { margin: 0; }',
})
export class FlowTestsComponent {
  private readonly service = inject(WorkflowAdminService);
  private readonly format = inject(LocalFormat);

  readonly definitionId = input.required<string>();
  readonly versionId = input.required<string>();
  /** Every step's name. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  /** What is drawn gets saved first; false when that did not work. */
  readonly ready = input.required<() => Promise<boolean>>();
  readonly coverage = model<FlowCoverage | null>(null);
  readonly picked = output<string>();

  protected readonly work = pageWork();
  protected readonly reach = computed(() => {
    const { covered = [], uncovered = [] } = this.coverage() ?? {};
    return { covered: this.format.number(covered.length), total: this.format.number(covered.length + uncovered.length) };
  });
  protected readonly missed = computed(() => (this.coverage()?.uncovered ?? []).flatMap(id => { const name = this.names().get(id); return name ? [{ id, name }] : []; }));

  protected async run(): Promise<void> {
    if (!(await this.ready()())) return;
    const done = await this.work.run(this.service.versionCoverage(this.definitionId(), this.versionId()));
    if (done) this.coverage.set(done.answer);
  }
}
