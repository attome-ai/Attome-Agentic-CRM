import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { AuthService, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { type NewNumber, UNKNOWN_SENDERS, WhatsAppService } from './whatsapp.service';

/** Connects a WhatsApp Business number with what Meta says about it. */
@Component({
  selector: 'xrm-connect-number',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    @let now = draft();
    <base-modal side testId="connect-number" [open]="true" [heading]="'whatsapp.connect' | translate" [lead]="'whatsapp.connectLead' | translate" (closed)="closed.emit()">
      <form id="connect-number" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'whatsapp.name' | translate }}</span>
          <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="now.name" (input)="patch({ name: $any($event.target).value })" /><span class="hint">{{ 'whatsapp.nameHint' | translate }}</span></label>
        <label class="field"><span>{{ 'whatsapp.phone' | translate }}</span>
          <input required inputmode="numeric" pattern="[0-9]+" dir="ltr" autocomplete="off" data-phone [value]="now.phone" (input)="patch({ phone: $any($event.target).value })" /><span class="hint">{{ 'whatsapp.phoneHint' | translate }}</span></label>
        <label class="field"><span>{{ 'whatsapp.account' | translate }}</span>
          <input required inputmode="numeric" pattern="[0-9]+" dir="ltr" autocomplete="off" data-account [value]="now.account" (input)="patch({ account: $any($event.target).value })" /></label>
        <label class="field"><span>{{ 'whatsapp.accessToken' | translate }}</span>
          <input type="password" required dir="ltr" autocomplete="new-password" data-token [value]="now.accessToken" (input)="patch({ accessToken: $any($event.target).value })" /><span class="hint">{{ 'whatsapp.accessTokenHint' | translate }}</span></label>
        <label class="field"><span>{{ 'whatsapp.appSecret' | translate }}</span>
          <input type="password" required dir="ltr" autocomplete="new-password" data-app-secret [value]="now.appSecret" (input)="patch({ appSecret: $any($event.target).value })" /><span class="hint">{{ 'whatsapp.appSecretHint' | translate }}</span></label>
        <fieldset class="choice-cards"><legend>{{ 'whatsapp.unknown' | translate }}</legend>
          @for (one of unknown; track one) {
            <label><input type="radio" name="unknown-sender" [value]="one" [checked]="now.unknown === one" (change)="patch({ unknown: one })" /><strong>{{ 'whatsapp.unknownSender.' + one | translate }}</strong></label>
          }
        </fieldset>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="connect-number" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'whatsapp.connectDo' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class ConnectNumberComponent {
  private readonly service = inject(WhatsAppService);
  private readonly me = inject(AuthService).userId;
  /** The new number's id. */
  readonly saved = output<string>();
  readonly closed = output<void>();

  protected readonly unknown = UNKNOWN_SENDERS;
  protected readonly work = pageWork();
  protected readonly draft = signal<NewNumber>({ name: '', phone: '', account: '', accessToken: '', appSecret: '', unknown: 'lead' });
  protected readonly ready = computed(() => {
    const { name, phone, account, accessToken, appSecret } = this.draft();
    return [name, accessToken, appSecret].every(text => !!text.trim()) && [phone, account].every(text => /^\d+$/.test(text.trim()));
  });

  protected patch(part: Partial<NewNumber>): void { this.draft.update(draft => ({ ...draft, ...part })); }

  protected async save(): Promise<void> {
    const me = this.me();
    if (!me || !this.ready()) return;
    const done = await this.work.run(this.service.connect(this.draft(), me));
    if (done) this.saved.emit(done.answer.id);
  }
}
