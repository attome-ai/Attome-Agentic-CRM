import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { DataRequestsService } from './data-requests.service';
import { RequestWords } from './request-words';

const ENDS = ['fulfilled', 'rejected'] as const;

/** Ends a request that was answered some other way, or turns it down; both with a note. */
@Component({
  selector: 'xrm-close-request',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal testId="close-request" [open]="true" [heading]="'dataRequests.close' | translate" [lead]="'dataRequests.closeLead' | translate" (closed)="closed.emit()">
      <form id="close-request" class="field-stack" (submit)="$event.preventDefault(); save()">
        <fieldset class="choice-cards">
          <legend>{{ 'dataRequests.ends' | translate }}</legend>
          @for (one of ends; track one) {
            <label><input type="radio" name="request-end" [value]="one" [checked]="end() === one" (change)="end.set(one)" /><strong>{{ words.say('end.' + one) }}</strong><span class="hint">{{ words.say('endText.' + one) }}</span></label>
          }
        </fieldset>
        <label class="field"><span>{{ 'dataRequests.note' | translate }}</span>
          <textarea required rows="4" maxlength="4000" dir="auto" data-note [value]="note()" (input)="note.set($any($event.target).value); failed.set(null)"></textarea>
          <span class="hint">{{ words.say('noteHint.' + end()) }}</span></label>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="close-request" class="btn btn-primary" data-save [disabled]="busy()">{{ 'dataRequests.close' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CloseRequestComponent {
  private readonly service = inject(DataRequestsService);
  protected readonly words = inject(RequestWords);

  readonly request = input.required<string>();
  /** How it ended. */
  readonly saved = output<(typeof ENDS)[number]>();
  readonly closed = output();

  protected readonly ends = ENDS;
  protected readonly end = signal<(typeof ENDS)[number]>('fulfilled');
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async save(): Promise<void> {
    const [end, note] = [this.end(), this.note().trim()];
    if (this.busy() || !note) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.service.close(this.request(), end, note));
      this.saved.emit(end);
    } catch (error) {
      this.failed.set(this.words.fault(error));
    } finally {
      this.busy.set(false);
    }
  }
}
