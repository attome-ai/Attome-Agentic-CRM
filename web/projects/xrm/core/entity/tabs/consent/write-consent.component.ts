import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { ConsentWords, type PurposeConsent, WAYS } from './consent-data';

/** Writes down that somebody agreed to a purpose, or no longer does: which way, on which day, and how that is known. */
@Component({
  selector: 'xrm-write-consent',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" testId="write-consent" [heading]="(grant() ? 'consents.recordFor' : 'consents.withdrawFor') | translate: { purpose: words.purpose(purpose().key) }"
                [lead]="(grant() ? 'consents.recordText' : 'consents.withdrawText') | translate" (closed)="closed.emit()">
      <form id="write-consent" class="field-stack" (submit)="$event.preventDefault(); write()">
        @if (grant() && companyOut()) {
          <p class="notice" data-tone="warning" data-company-out><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'consents.companyOut' | translate }}</p>
        }
        <label class="field"><span>{{ (grant() ? 'consents.which' : 'consents.stop') | translate }}</span>
          <select data-way (change)="way.set($any($event.target).value)">
            @for (one of ways; track one) { <option [value]="one" [selected]="one === way()">{{ words.way(one) }}</option> }
          </select></label>
        <label class="field"><span>{{ 'consents.day' | translate }}</span>
          <input type="date" required data-day [max]="today" [value]="day()" (input)="day.set($any($event.target).value)" /></label>
        <label class="field"><span>{{ 'consents.evidence' | translate }}</span>
          <textarea rows="2" maxlength="1000" data-evidence [value]="evidence()" (input)="evidence.set($any($event.target).value)"></textarea>
          <span class="hint">{{ 'consents.evidenceHint' | translate }}</span></label>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="write-consent" class="btn btn-primary" data-write [disabled]="work.busy() || !day()">{{ (grant() ? 'consents.record' : 'consents.withdraw') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class WriteConsentComponent {
  private readonly sdk = inject(SdkService);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(ConsentWords);

  readonly purpose = input.required<PurposeConsent>();
  /** They agree; false when they withdraw. */
  readonly grant = input.required<boolean>();
  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly written = output();
  readonly closed = output();

  protected readonly work = pageWork();
  protected readonly ways = WAYS;
  protected readonly today = this.format.today();
  protected readonly way = signal('any');
  protected readonly day = signal(this.today);
  protected readonly evidence = signal('');
  protected readonly companyOut = computed(() => this.purpose().channels.some(channel => channel.by_company));

  protected async write(): Promise<void> {
    const [grant, day] = [this.grant(), this.day()];
    if (!day) return;
    const body = {
      purpose_key: this.purpose().key, regarding_entity: this.entity(), regarding_id: this.recordId(),
      channel: this.way(), occurred_at: this.moment(day, grant), evidence: this.evidence().trim() || undefined,
    };
    if (await this.work.run(this.sdk.post(`/api/v1/consents/${grant ? 'grant' : 'withdraw'}`, { body }))) this.written.emit();
  }

  /** Said today, it counts from now on. On an earlier day a yes counts from the morning and a no from the evening: of the two, the no stands. */
  private moment(day: string, grant: boolean): string | undefined {
    return day === this.today ? undefined : this.format.at(day, grant ? 0 : 23 * 60 + 59).toISOString();
  }
}
