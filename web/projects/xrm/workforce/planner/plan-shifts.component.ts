import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, addDays, daysBetween, weekStart } from '@attome/base';
import { MessageComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ScheduleSummary, WorkforceApiService } from '../workforce-api.service';

/** Most days one schedule covers. */
const MOST_DAYS = 31;

/** Asks for the days of a new schedule and has a draft of it made. What a draft cannot be made without is said before. */
@Component({
  selector: 'xrm-plan-shifts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, OutcomeComponent, RouterLink, TranslatePipe],
  template: `
    <base-modal [open]="true" testId="plan-shifts" [heading]="'xrm.workforce.plan.title' | translate" [lead]="'xrm.workforce.plan.lead' | translate" (closed)="closed.emit()">
      @if (basis.error(); as text) { <base-message kind="error" [text]="text" [canRetry]="false" /> }
      @else if (basis.value(); as found) {
        <form id="plan-shifts-form" class="field-stack" (submit)="$event.preventDefault(); plan()">
          <base-outcome [work]="work" />
          @if (!found.templates) {
            <p class="notice" data-tone="warning" data-needs="templates"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'xrm.workforce.plan.noTemplates' | translate }}
              <a routerLink="/xrm/entity/wfm_shift_template/form" [queryParams]="{ planning_group_ref: group() }">{{ 'xrm.workforce.plan.addTemplate' | translate }}</a></p>
          }
          @if (!found.members) {
            <p class="notice" data-tone="warning" data-needs="members"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'xrm.workforce.plan.noMembers' | translate }}
              <a routerLink="/xrm/entity/wfm_group_member/form" [queryParams]="{ planning_group_ref: group() }">{{ 'xrm.workforce.plan.addMember' | translate }}</a></p>
          }
          <label class="field"><span>{{ 'xrm.workforce.plan.first' | translate }}</span>
            <input type="date" required data-plan="from" [value]="from()" (input)="from.set($any($event.target).value)" /></label>
          <label class="field"><span>{{ 'xrm.workforce.plan.last' | translate }}</span>
            <input type="date" required data-plan="to" [min]="from()" [value]="to()" (input)="to.set($any($event.target).value)" />
            @if (wrong(); as text) { <span class="field-error" role="alert">{{ text }}</span> } @else { <span class="hint">{{ 'xrm.workforce.plan.most' | translate: { days: most } }}</span> }
          </label>
        </form>
      } @else { <base-message kind="loading" [rows]="2" /> }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="plan-shifts-form" class="btn btn-primary" data-plan="go" [disabled]="work.busy() || !ready()">{{ 'xrm.workforce.plan.go' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class PlanShiftsComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly group = input.required<string>();
  /** The schedules there are: the next one starts where the last one ends. */
  readonly schedules = input<readonly ScheduleSummary[]>([]);
  readonly closed = output<void>();
  /** A draft for these days is on its way. */
  readonly planned = output<{ from: string; to: string }>();

  protected readonly most = MOST_DAYS;
  protected readonly work = pageWork();
  protected readonly basis = answerTo(() => this.group(), group => this.api.basis(group));

  protected readonly from = linkedSignal(() => {
    const today = this.format.today();
    const last = this.schedules().map(one => one.period_to ?? '').sort().at(-1) ?? '';
    return last >= today ? addDays(last, 1) : addDays(weekStart(today), 7);
  });
  protected readonly to = linkedSignal(() => this.from() ? addDays(this.from(), 13) : '');

  protected readonly wrong = computed(() => {
    if (!this.from() || !this.to()) return '';
    const days = daysBetween(this.from(), this.to()) + 1;
    if (days < 1) return this.lang.translate('xrm.workforce.plan.backwards');
    return days > MOST_DAYS ? this.lang.translate('xrm.workforce.plan.tooLong', { days: MOST_DAYS }) : '';
  });
  protected readonly ready = computed(() => !!this.from() && !!this.to() && !this.wrong() && !!this.basis.value()?.templates && !!this.basis.value()?.members);

  protected async plan(): Promise<void> {
    if (!this.ready()) return;
    const [from, to] = [this.from(), this.to()];
    if (await this.work.run(this.api.build(this.group(), from, to))) this.planned.emit({ from, to });
  }
}
