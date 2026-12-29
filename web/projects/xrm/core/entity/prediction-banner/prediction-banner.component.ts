import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, inRow } from '@attome/base';
import { Prediction, PredictionsService } from '@attome/xrm/core/admin/data';

/** How many of the reasons behind a prediction are named. */
const REASONS = 3;

/**
 * M36 Phase 0+1 (Predictive Intelligence, D-473): what is likely to become of
 * this record, from its newest prediction
 * (`GET /api/v1/predictions?regarding_entity=&regarding_id=`), with the
 * fields that speak for it. Draws nothing until there is one. The server
 * asks for the caller's own read right on the record, so everybody who may
 * open the record sees it.
 */
@Component({
  selector: 'xrm-prediction-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (!dismissed() && latest(); as prediction) {
      <div class="notice" role="note" data-testid="prediction" [attr.data-tone]="prediction.label === 'breach' ? 'warning' : 'info'">
        <i class="las la-chart-line" aria-hidden="true"></i>
        <p>
          {{ (prediction.label === 'breach' ? 'prediction.breach' : 'prediction.onTrack') | translate: { chance: chance() } }}
          @if (reasons(); as names) { {{ 'prediction.because' | translate: { fields: names } }} }
          @if (prediction.resolved) { {{ 'prediction.known' | translate }} }
        </p>
        <button type="button" class="icon-btn" [attr.aria-label]="'ui.close' | translate" (click)="dismissed.set(true)"><i class="las la-times" aria-hidden="true"></i></button>
      </div>
    }
  `,
  styles: ':host { display: contents; }',
})
export class PredictionBannerComponent {
  private readonly api = inject(PredictionsService);
  private readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string>();
  readonly recordId = input<string | null>(null);
  /** What a field is called, for the reasons. */
  readonly labelOf = input<(field: string) => string>(field => field);

  readonly dismissed = signal(false);
  readonly latest = signal<Prediction | null>(null);
  protected readonly chance = computed(() => this.format.percent(this.latest()?.score ?? 0, 0));
  protected readonly reasons = computed(() =>
    inRow((this.latest()?.explanation ?? []).slice(0, REASONS).map(reason => this.labelOf()(reason.key)), this.lang));

  constructor() {
    effect(onCleanup => {
      const entity = this.entity();
      const recordId = this.recordId();
      this.dismissed.set(false);
      this.latest.set(null);
      if (!recordId) return;
      // A record type nobody predicts for, or a failure: the record is shown without it.
      const sub = this.api.forRecord(entity, recordId, 1).subscribe({
        next: page => this.latest.set(page.items[0] ?? null),
        error: () => this.latest.set(null),
      });
      onCleanup(() => sub.unsubscribe());
    });
  }
}
