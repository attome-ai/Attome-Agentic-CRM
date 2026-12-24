import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { type DataRequest, DataRequestsService, REQUEST_KINDS, type RequestKind } from './data-requests.service';
import { RequestWords } from './request-words';

/** Records what a person asks about their own data, so that it is answered in time. */
@Component({
  selector: 'xrm-new-request',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="new-request" [open]="true" [heading]="'dataRequests.add' | translate" [lead]="'dataRequests.addLead' | translate" (closed)="closed.emit()">
      <form id="new-request" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'dataRequests.reference' | translate }}</span>
          <input required maxlength="320" dir="auto" autocomplete="off" data-reference [value]="reference()" (input)="reference.set($any($event.target).value); failed.set(null)" />
          <span class="hint">{{ 'dataRequests.referenceHint' | translate }}</span></label>
        <fieldset class="choice-cards">
          <legend>{{ 'dataRequests.wants' | translate }}</legend>
          @for (one of kinds; track one) {
            <label><input type="radio" name="request-kind" required [value]="one" [checked]="kind() === one" (change)="kind.set(one)" /><strong>{{ words.kind(one) }}</strong><span class="hint">{{ words.say('about.' + one) }}</span></label>
          }
        </fieldset>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-request" class="btn btn-primary" data-save [disabled]="busy()">{{ 'dataRequests.record' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewRequestComponent {
  private readonly service = inject(DataRequestsService);
  private readonly lang = inject(LangService);
  protected readonly words = inject(RequestWords);

  readonly saved = output<DataRequest>();
  readonly closed = output();

  protected readonly kinds = REQUEST_KINDS;
  protected readonly reference = signal('');
  protected readonly kind = signal<RequestKind | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async save(): Promise<void> {
    const [reference, kind] = [this.reference().trim(), this.kind()];
    if (this.busy() || !reference || !kind) return;
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(this.service.add(reference, kind)));
    } catch (error) {
      this.failed.set(this.lang.errorText(error as Parameters<LangService['errorText']>[0]));
    } finally {
      this.busy.set(false);
    }
  }
}
