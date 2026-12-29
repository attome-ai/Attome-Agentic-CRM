import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { SdkService, LocalNumberPipe, TranslatePipe } from '@attome/base';

/** `attome_commission::statement::CommissionEstimate`. */
export interface CommissionEstimate {
  period_id: string;
  participant_id: string;
  payout: number | string;
  period_change: number | string;
}

/**
 * The commission estimator on a deal (roadmap F10-T15): what winning this
 * deal would pay the reader in the current period, worked out by the
 * server from their published plan without writing anything. It stays
 * hidden for a reader on no plan (the route answers 403 or 404).
 */
@Component({
  selector: 'xrm-commission-estimate-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LocalNumberPipe, TranslatePipe],
  template: `
    @if (available()) {
      <section class="card">
        <div class="section-header"><h2>{{ 'commission.estimate.title' | translate }}</h2></div>
        @if (estimate(); as e) {
          <dl class="facts">
            <dt>{{ 'commission.estimate.payout' | translate }}</dt><dd data-payout>{{ +e.payout | localNumber }}</dd>
            <dt>{{ 'commission.estimate.change' | translate }}</dt><dd>{{ +e.period_change | localNumber }}</dd>
          </dl>
        } @else {
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="run()">
            @if (busy()) { <i class="las la-circle-notch spin" aria-hidden="true"></i> }{{ 'commission.estimate.run' | translate }}
          </button>
        }
      </section>
    }
  `,
  styles: ':host { display: contents; }',
})
export class CommissionEstimatePanelComponent {
  private readonly sdk = inject(SdkService);

  readonly opportunityId = input<string | null>(null);

  readonly estimate = signal<CommissionEstimate | null>(null);
  readonly available = signal(true);
  readonly busy = signal(false);

  constructor() {
    effect(() => {
      this.opportunityId();
      untracked(() => { this.estimate.set(null); this.available.set(true); });
    });
  }

  run(): void {
    const id = this.opportunityId();
    if (!id) return;
    this.busy.set(true);
    this.sdk.post<CommissionEstimate>('/api/v1/commission/estimate', { body: { opportunity_id: id } }).subscribe({
      next: e => { this.busy.set(false); this.estimate.set(e); },
      // On no plan, or not the reader's deal: nothing to estimate.
      error: () => { this.busy.set(false); this.available.set(false); },
    });
  }
}
