import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { CatalogWords } from './catalog-words';
import { DataCatalogService } from './data-catalog.service';

/** Asks the people who look after something for access to it. */
@Component({
  selector: 'xrm-ask-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal testId="ask-access" [open]="true" [heading]="words.say('askFor', { name: name() })" [lead]="'dataCatalog.askLead' | translate" (closed)="closed.emit()">
      <form id="ask-access" class="field-stack" (submit)="$event.preventDefault(); send()">
        <label class="field"><span>{{ 'dataCatalog.reason' | translate }}</span>
          <textarea required rows="4" maxlength="1000" dir="auto" data-reason [value]="reason()" (input)="reason.set($any($event.target).value); failed.set(null)"></textarea>
          <span class="hint">{{ 'dataCatalog.reasonHint' | translate }}</span></label>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="ask-access" class="btn btn-primary" data-send [disabled]="busy()">{{ 'dataCatalog.send' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class AskAccessComponent {
  private readonly service = inject(DataCatalogService);
  protected readonly words = inject(CatalogWords);

  readonly asset = input.required<string>();
  readonly name = input.required<string>();
  readonly sent = output();
  readonly closed = output();

  protected readonly reason = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async send(): Promise<void> {
    const reason = this.reason().trim();
    if (this.busy() || !reason) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.service.ask(this.asset(), reason));
      this.sent.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'askedAlready'));
    } finally {
      this.busy.set(false);
    }
  }
}
