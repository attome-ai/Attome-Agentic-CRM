import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';

/**
 * L6-T7: how full a field is in its record type's latest data profile.
 * Nothing shows for a field that was never profiled: that is not an empty one.
 */
@Component({
  selector: 'xrm-fill-rate-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (share(); as text) { <span class="badge" [attr.data-tone]="tone()" data-fill-rate [attr.title]="lang.translate('governance.catalog.profile.fillRateHint')">{{ text }}</span> }
  `,
})
export class FillRateBadgeComponent {
  readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The fill rate, 0 to 100, or `null` when the field was not profiled. */
  readonly rate = input<number | null | undefined>(null);
  readonly share = computed(() => (typeof this.rate() === 'number' ? this.format.percent(this.rate()! / 100) : ''));
  readonly tone = computed(() => ((this.rate() ?? 0) >= 90 ? 'good' : (this.rate() ?? 0) >= 50 ? 'warning' : 'danger'));
}
