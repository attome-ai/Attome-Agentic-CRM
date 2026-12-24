import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { OutcomeComponent, StatusComponent, type Tone, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { AiCollectionsService, type PaymentPromise, awaitsReview, stillOpen } from './ai-collections.service';

const TONES: Record<string, Tone> = {
  open: 'info', kept: 'good', broken: 'danger', pending: 'warning', confirmed: 'good', rejected: 'neutral',
  reminded: 'info', drafted: 'info', sent: 'good', dismissed: 'neutral', resolved: 'good',
};

/**
 * On an invoice: what the customer promised to pay, and the reminders that went
 * out. A promise an agent read out of a message waits until a person confirms
 * it; an open one is marked as kept or not. Draws nothing while there is neither.
 */
@Component({
  selector: 'xrm-ai-collections-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, StatusComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    @if (promises.value()?.items; as list) {
      @if (list.length) {
        <section class="xf-section" data-part="promises">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ 'aiCollections.promises' | translate }}</h2></div>
          <div class="xf-section-body">
            <ul class="row-list">
              @for (one of list; track one.id) {
                <li [attr.data-promise]="one.id">
                  <span class="row-text">{{ promised(one) }}</span>
                  @if (one.review_status && one.review_status !== 'confirmed') { <base-status [state]="one.review_status" [label]="'aiCollections.review.' + one.review_status | translate" [tone]="tone(one.review_status)" /> }
                  @else if (one.status) { <base-status [state]="one.status" [label]="'aiCollections.status.' + one.status | translate" [tone]="tone(one.status)" /> }
                  @if (one.note) { <q class="row-note" dir="auto">{{ one.note }}</q> }
                  @if (pending(one)) {
                    <span class="btn-row-inline">
                      <button type="button" class="btn btn-sm" data-confirm [disabled]="work.busy()" (click)="review(one, true)">{{ 'aiCollections.confirm' | translate }}</button>
                      <button type="button" class="btn btn-sm" data-reject [disabled]="work.busy()" (click)="review(one, false)">{{ 'aiCollections.reject' | translate }}</button>
                    </span>
                  } @else if (open(one)) {
                    <span class="btn-row-inline">
                      <button type="button" class="btn btn-sm" data-kept [disabled]="work.busy()" (click)="mark(one, 'kept')">{{ 'aiCollections.kept' | translate }}</button>
                      <button type="button" class="btn btn-sm" data-broken [disabled]="work.busy()" (click)="mark(one, 'broken')">{{ 'aiCollections.broken' | translate }}</button>
                    </span>
                  }
                </li>
              }
            </ul>
          </div>
        </section>
      }
    } @else if (failed()) { <p class="notice" data-tone="danger" role="alert" data-failed-read><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ failed() }}</p> }
    @if (reminders.value()?.items; as list) {
      @if (list.length) {
        <section class="xf-section" data-part="reminders">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ 'aiCollections.reminders' | translate }}</h2></div>
          <div class="xf-section-body">
            <ul class="row-list">
              @for (one of list; track one.id) {
                <li [attr.data-reminder]="one.id">
                  <span class="row-text">{{ format.day(one.window_start) }}</span>
                  <span class="row-note">{{ 'aiCollections.reason.' + one.reason | translate }}</span>
                  <base-status [state]="one.status" [label]="'aiCollections.reminderStatus.' + one.status | translate" [tone]="tone(one.status)" />
                </li>
              }
            </ul>
          </div>
        </section>
      }
    }
  `,
  styles: `:host { display: contents; }`,
})
export class AiCollectionsPanelComponent {
  private readonly collections = inject(AiCollectionsService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly invoiceId = input.required<string>();
  /** The invoice's currency: a promise is made in it. */
  readonly currency = input<string | null | undefined>(null);

  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));
  private readonly asked = computed(() => ({ id: this.invoiceId(), turn: this.turn() }));
  protected readonly promises = answerTo(() => this.asked(), ({ id }) => this.collections.promises(id));
  protected readonly reminders = answerTo(() => this.asked(), ({ id }) => this.collections.reminders(id));
  /** "Not found" is a deployment without these reminders: there is nothing to say. */
  protected readonly failed = computed(() => (this.promises.problem()?.status === 404 ? null : this.promises.error()));

  protected readonly pending = awaitsReview;
  protected readonly open = stillOpen;

  protected tone(state: string): Tone { return TONES[state] ?? 'neutral'; }

  protected promised(one: PaymentPromise): string {
    const code = this.currency();
    const amount = one.promised_amount === null ? '' : code ? this.format.money(one.promised_amount, code, true) : this.format.number(one.promised_amount);
    const day = one.promised_date ? this.format.day(one.promised_date) : '';
    return amount && day ? this.lang.translate('aiCollections.promised', { amount, day }) : amount || day || '—';
  }

  protected review(promise: PaymentPromise, confirm: boolean): void { void this.work.run(this.collections.review(promise, confirm)); }

  protected mark(promise: PaymentPromise, status: 'kept' | 'broken'): void { void this.work.run(this.collections.setStatus(promise, status)); }
}
