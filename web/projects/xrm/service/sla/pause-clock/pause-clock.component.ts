import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { SLA_PAUSE_REASONS, SlaPauseReason } from '../sla.service';

/** Asks why a ticket's clock is to be paused. */
@Component({
  selector: 'xrm-pause-clock',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal [open]="open()" [heading]="'serviceSla.action.pause' | translate" [lead]="'serviceSla.pauseLead' | translate"
                testId="pause-clock" (closed)="closed.emit(null)">
      <form id="pause-clock-form" (submit)="$event.preventDefault(); closed.emit(reason())">
        <fieldset>
          <legend>{{ 'serviceSla.pauseReason' | translate }}</legend>
          @for (one of reasons; track one) {
            <label class="checkbox-row">
              <input type="radio" name="pause-reason" [value]="one" [checked]="reason() === one" (change)="reason.set(one)">
              {{ 'serviceSla.pauseReasons.' + one | translate }}
            </label>
          }
        </fieldset>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="pause-clock-form" class="btn-primary" data-testid="sla-pause-confirm">{{ 'serviceSla.action.pause' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class PauseClockComponent {
  readonly open = input.required<boolean>();
  /** The reason chosen, or null when the person changed their mind. */
  readonly closed = output<SlaPauseReason | null>();

  protected readonly reasons = SLA_PAUSE_REASONS;
  protected readonly reason = signal<SlaPauseReason>('waiting_customer');
}
