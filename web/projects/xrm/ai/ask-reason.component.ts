import { ChangeDetectionStrategy, Component, booleanAttribute, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, type PageWork } from '@attome/base/ui';

/** Asks before something is stopped or started again, and why. The page does it and closes this. */
@Component({
  selector: 'xrm-ai-ask-reason',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="ask-reason" [open]="true" [heading]="heading()" [lead]="lead()" (closed)="closed.emit()">
      <form id="ask-reason-form" class="field-stack" (submit)="$event.preventDefault(); confirmed.emit(reason().trim())">
        <base-outcome [work]="work()" />
        <label class="field"><span>{{ 'aiWords.why' | translate }}</span><textarea rows="2" maxlength="500" data-reason [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="ask-reason-form" class="btn" [class]="danger() ? 'btn-danger-fill' : 'btn-primary'" data-confirm [disabled]="work().busy()">{{ confirm() }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class AskReasonComponent {
  readonly heading = input.required<string>();
  readonly lead = input('');
  /** The words on the button. */
  readonly confirm = input.required<string>();
  readonly danger = input(false, { transform: booleanAttribute });
  /** What the page does with the answer: its failure shows in here. */
  readonly work = input.required<PageWork>();
  /** The reason, '' without one. */
  readonly confirmed = output<string>();
  readonly closed = output<void>();
  protected readonly reason = signal('');
}
