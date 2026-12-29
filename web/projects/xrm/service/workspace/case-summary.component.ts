import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { Subscription } from 'rxjs';

interface SummaryOutcome {
  status: string;
  result?: { summary?: string; cached?: boolean };
}

/** The summary text in an action outcome, if it completed. Pure. */
export function summaryText(outcome: SummaryOutcome | null | undefined): string | null {
  if (!outcome || outcome.status !== 'completed') return null;
  const text = outcome.result?.summary;
  return typeof text === 'string' && text.trim() ? text : null;
}

/**
 * G1-T3: the case's AI summary in the workspace context panel. The server
 * makes it for the assignee two minutes after the thread goes quiet, so
 * opening the case is usually a cache hit; "Refresh" asks again. When AI is
 * off, unlicensed or refused, the panel shows nothing rather than an error.
 */
@Component({
  selector: 'xrm-service-case-summary',
  standalone: true,
  imports: [MessageComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (available()) {
      <section class="card" data-testid="case-summary" aria-labelledby="case-summary-title">
        <div class="section-header">
          <h2 id="case-summary-title">{{ 'serviceCaseSummary.title' | translate }}</h2>
          <button type="button" class="icon-btn" data-testid="case-summary-refresh" [disabled]="loading()" [attr.aria-label]="'serviceCaseSummary.refresh' | translate"
                  [attr.title]="'serviceCaseSummary.refresh' | translate" (click)="load()">
            <i class="las la-sync" [class.spin]="loading()" aria-hidden="true"></i>
          </button>
        </div>
        @if (summary(); as text) {
          <p class="case-summary-text" dir="auto" data-testid="case-summary-text">{{ text }}</p>
        } @else if (loading()) {
          <base-message kind="loading" [rows]="2" />
        } @else {
          <p class="muted">{{ 'serviceCaseSummary.none' | translate }}</p>
        }
      </section>
    }
  `,
  styles: `
    :host { display: contents; }
    .case-summary-text { margin: 0; white-space: pre-line; }
  `,
})
export class CaseSummaryComponent {
  private readonly sdk = inject(SdkService);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();

  readonly summary = signal<string | null>(null);
  readonly loading = signal(false);
  /** False once the action is refused: AI is not available to this person. */
  readonly available = signal(true);
  private asking?: Subscription;

  constructor() {
    effect(() => {
      // A new case loads its own summary.
      this.entity();
      this.recordId();
      this.summary.set(null);
      this.available.set(true);
      this.load();
    });
  }

  load(): void {
    const entity = this.entity();
    const recordId = this.recordId();
    if (!entity || !recordId) return;
    this.loading.set(true);
    // The answer about the case before must not land on this one.
    this.asking?.unsubscribe();
    this.asking = this.sdk
      .post<SummaryOutcome>('/api/v1/actions/record.summarize/invoke', { body: {
        args: { entity, record_id: recordId },
      } })
      .subscribe({
        next: outcome => {
          this.summary.set(summaryText(outcome));
          this.loading.set(false);
        },
        error: () => {
          this.available.set(false);
          this.loading.set(false);
        },
      });
  }
}
