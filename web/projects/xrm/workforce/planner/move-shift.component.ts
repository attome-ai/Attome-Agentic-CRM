import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { ComboComponent, type ComboOption, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { type AssignmentView, WorkforceApiService } from '../workforce-api.service';
import { WorkforceWords } from '../workforce-words';

/** Gives a shift to somebody else or moves it. Once a schedule is published the person is told, so the change needs a reason. */
@Component({
  selector: 'xrm-move-shift',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" testId="move-shift" [heading]="'xrm.workforce.move.title' | translate" [lead]="words.when(shift().start_at, shift().end_at)" (closed)="closed.emit()">
      <form id="move-shift-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <base-outcome [work]="work" />
        <div class="field">
          <label for="move-person">{{ 'xrm.workforce.person' | translate }}</label>
          <base-combo inputId="move-person" testId="move-person" required [options]="people()" [value]="person()" (valueChange)="person.set($event)" [text]="nameOf(person())" />
        </div>
        <label class="field"><span>{{ 'xrm.workforce.move.start' | translate }}</span>
          <input type="datetime-local" required data-move="start" [value]="start()" (input)="start.set($any($event.target).value)" /></label>
        <label class="field"><span>{{ 'xrm.workforce.move.end' | translate }}</span>
          <input type="datetime-local" required data-move="end" [value]="end()" (input)="end.set($any($event.target).value)" />
          @if (backwards()) { <span class="field-error" role="alert">{{ 'xrm.workforce.move.backwards' | translate }}</span> }
        </label>
        @if (published()) {
          <label class="field"><span>{{ 'xrm.workforce.reason' | translate }}</span>
            <input type="text" required maxlength="500" data-move="reason" [value]="reason()" (input)="reason.set($any($event.target).value)" />
            <span class="hint">{{ 'xrm.workforce.move.told' | translate }}</span>
          </label>
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="move-shift-form" class="btn btn-primary" data-move="save" [disabled]="work.busy() || !ready()">{{ 'xrm.workforce.move.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class MoveShiftComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(WorkforceWords);

  readonly shift = input.required<AssignmentView>();
  /** The planning group; only somebody in it can take the shift. */
  readonly group = input.required<string>();
  readonly published = input(false);
  readonly closed = output<void>();
  readonly saved = output<string>();

  protected readonly work = pageWork();
  private readonly members = answerTo(() => this.group(), group => this.api.members(group));
  protected readonly people = computed<ComboOption[]>(() => (this.members.value() ?? [])
    .map(id => ({ value: id, label: this.nameOf(id) })).sort((a, b) => compareText(a.label, b.label)));

  protected readonly person = linkedSignal<string | null>(() => this.shift().user_id ?? null);
  protected readonly start = linkedSignal(() => this.format.toInput(this.shift().start_at));
  protected readonly end = linkedSignal(() => this.format.toInput(this.shift().end_at));
  protected readonly reason = signal('');

  protected readonly backwards = computed(() => !!this.start() && !!this.end() && this.end() <= this.start());
  private readonly change = computed(() => {
    const shift = this.shift();
    const start = this.format.fromInput(this.start());
    const end = this.format.fromInput(this.end());
    const person = this.person();
    return {
      ...(person && person !== shift.user_id ? { user_id: person } : {}),
      ...(start && this.start() !== this.format.toInput(shift.start_at) ? { start_at: start } : {}),
      ...(end && this.end() !== this.format.toInput(shift.end_at) ? { end_at: end } : {}),
    };
  });
  protected readonly ready = computed(() => !!this.person() && !!this.start() && !!this.end() && !this.backwards()
    && Object.keys(this.change()).length > 0 && (!this.published() || !!this.reason().trim()));

  protected nameOf(id: string | null): string { return id ? this.names.record(PERSON, id) || this.lang.translate('names.person') : ''; }

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const reason = this.reason().trim();
    const done = await this.work.run(this.words.explained(this.api.move(this.shift(), { ...this.change(), ...(reason ? { reason } : {}) })));
    if (done) this.saved.emit(this.lang.translate('xrm.workforce.move.done', { name: this.nameOf(this.person()), when: this.words.when(done.answer.start_at, done.answer.end_at) }));
  }
}
