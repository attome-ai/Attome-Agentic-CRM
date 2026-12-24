import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

/** `GET /api/v1/legal-holds/{id}`. */
interface Notice {
  matter_reference: string;
  notified_at: string;
  acknowledged_at: string | null;
  released_at: string | null;
}

/**
 * R4-T1: what somebody who must keep everything about a matter opens from
 * the email that told them: what they must do, and that they have read it.
 */
@Component({
  selector: 'xrm-legal-hold-notice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'legalHoldNotice.title' | translate" />
      <div class="card">
        @if (notice.problem()?.status === 404) {
          <base-message kind="empty" icon="las la-gavel" [heading]="'legalHoldNotice.missing' | translate" [text]="'legalHoldNotice.missingText' | translate" data-testid="hold-missing" />
        } @else if (notice.error(); as message) {
          <base-message kind="error" [text]="message" (retry)="again()" />
        } @else if (notice.value(); as shown) {
          <div class="field-stack">
            <h2 dir="auto">{{ shown.matter_reference }}</h2>
            @if (shown.released_at) {
              <p class="notice" data-tone="good" data-testid="hold-released"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'legalHoldNotice.released' | translate: { day: format.day(shown.released_at) } }}</p>
            } @else {
              <p>{{ 'legalHoldNotice.keep' | translate }}</p>
            }
            <dl class="facts">
              <dt>{{ 'legalHoldNotice.told' | translate }}</dt><dd>{{ format.day(shown.notified_at) }}</dd>
              @if (shown.acknowledged_at) { <dt>{{ 'legalHoldNotice.read' | translate }}</dt><dd data-testid="hold-read">{{ format.day(shown.acknowledged_at) }}</dd> }
            </dl>
            @if (refused(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
            @if (!shown.acknowledged_at && !shown.released_at) {
              <div><button type="button" class="btn-primary" data-testid="hold-acknowledge" [disabled]="busy()" (click)="acknowledge()">{{ 'legalHoldNotice.acknowledge' | translate }}</button></div>
            }
          </div>
        } @else {
          <base-message kind="loading" [rows]="3" />
        }
      </div>
    </section>
  `,
  styles: `.field-stack { max-inline-size: 60ch; } .field-stack > * { margin: 0; }`,
})
export class LegalHoldNoticeComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  /** The hold, from the route. */
  readonly id = input.required<string>();

  private readonly turn = signal(0);
  protected readonly notice = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.sdk.get<Notice>(`/api/v1/legal-holds/${encodeURIComponent(id)}`));
  protected readonly busy = signal(false);
  protected readonly refused = signal<string | null>(null);

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  protected acknowledge(): void {
    this.busy.set(true);
    this.refused.set(null);
    this.sdk.post(`/api/v1/legal-holds/${encodeURIComponent(this.id())}/acknowledge`, { body: {} }).subscribe({
      next: () => {
        this.busy.set(false);
        this.again();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.refused.set(this.lang.errorText(e));
      },
    });
  }
}
