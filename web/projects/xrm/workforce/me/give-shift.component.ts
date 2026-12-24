import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, TranslatePipe, compareText } from '@attome/base';
import { ComboComponent, type ComboOption, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { type AssignmentView, WorkforceApiService } from '../workforce-api.service';
import { WorkforceWords } from '../workforce-words';

/** Gives one's own shift to a colleague. It is theirs at once when that breaks no rule and leaves nobody short; otherwise a planner decides. */
@Component({
  selector: 'xrm-give-shift',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" testId="give-shift" [heading]="'xrm.workforce.give.title' | translate" [lead]="words.when(shift().start_at, shift().end_at)" (closed)="closed.emit()">
      <form id="give-shift-form" class="field-stack" (submit)="$event.preventDefault(); give()">
        <base-outcome [work]="work" />
        <div class="field">
          <label for="give-to">{{ 'xrm.workforce.give.to' | translate }}</label>
          @if (colleagues(); as all) { <base-combo inputId="give-to" testId="give-to" required [options]="all" [value]="to()" (valueChange)="to.set($event)" [placeholder]="'pickers.person' | translate" /> }
          @else { <xrm-record-picker inputId="give-to" testId="give-to" required [value]="to()" (valueChange)="to.set($event)" /> }
          <span class="hint">{{ 'xrm.workforce.give.hint' | translate }}</span>
        </div>
        <label class="field"><span>{{ 'xrm.workforce.reason' | translate }}</span>
          <input type="text" maxlength="500" data-give-reason [value]="reason()" (input)="reason.set($any($event.target).value)" /></label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="give-shift-form" class="btn btn-primary" data-give-go [disabled]="work.busy() || !to()">{{ 'xrm.workforce.give.go' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class GiveShiftComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  protected readonly words = inject(WorkforceWords);

  readonly shift = input.required<AssignmentView>();
  /** Who is in the same planning group; null when this person may not see that, then everybody can be looked up. */
  readonly people = input.required<readonly string[] | null>();
  readonly closed = output<void>();
  readonly given = output<string>();

  protected readonly work = pageWork();
  protected readonly to = signal<string | null>(null);
  protected readonly reason = signal('');
  protected readonly colleagues = computed<ComboOption[] | null>(() => this.people()
    ?.map(id => ({ value: id, label: this.nameOf(id) })).sort((a, b) => compareText(a.label, b.label)) ?? null);

  protected async give(): Promise<void> {
    const to = this.to();
    if (!to) return;
    const done = await this.work.run(this.words.explained(this.api.giveAway(this.shift().id, to, this.reason().trim())));
    if (!done) return;
    const { status, waiting_because } = done.answer;
    this.given.emit(status === 'approved' ? this.say('done', { name: this.nameOf(to) }) : [this.say('waits'), ...(waiting_because ? [this.words.reason(waiting_because)] : [])].join(' '));
  }

  private nameOf(id: string): string { return this.names.record(PERSON, id) || this.lang.translate('names.person'); }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.workforce.give.${key}`, values); }
}
