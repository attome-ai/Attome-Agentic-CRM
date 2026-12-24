import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { DayPipe, LangService, LocalFormat, TranslatePipe } from '@attome/base';

import type { DeliverabilityAlert } from './deliverability.service';

/**
 * The deliverability alerts raised by the daily evaluation (roadmap E6-T10)
 * with what to do about each (E6-T13): the kind, the sending domain or
 * blocklisted target, the figure against its limit, and the guidance text
 * from the catalog (`deliverabilityAlert.<kind>`). Figures and domains stay
 * left to right inside Arabic text.
 */
@Component({
  selector: 'xrm-deliverability-guidance',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, TranslatePipe],
  template: `
    <section [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'" aria-labelledby="dg-title" data-testid="dg">
      <div class="section-header"><h2 id="dg-title">{{ 'marketingDeliverability.alerts' | translate }}</h2></div>
      @for (a of alerts(); track a.day + a.kind + a.subject) {
        <div class="notice" [attr.data-tone]="a.kind === 'reputation_drop' ? 'warning' : 'danger'" data-testid="dg-item">
          <i class="las la-exclamation-triangle" aria-hidden="true"></i>
          <div>
            <strong>{{ 'marketingDeliverability.kind.' + a.kind | translate }}</strong> · <span dir="ltr">{{ a.subject }}</span> · {{ a.day | day }}
            @if (a.threshold > 0) {
              · <span dir="ltr">{{ format.percent(a.value / 100, 2) }}</span>, {{ 'marketingDeliverability.limit' | translate }} <span dir="ltr">{{ format.percent(a.threshold / 100, 2) }}</span>
            }
            <p class="dg-guidance" data-testid="dg-guidance">{{ a.guidance_key | translate }}</p>
          </div>
        </div>
      } @empty {
        <p class="muted" data-testid="dg-empty">{{ 'marketingDeliverability.noAlerts' | translate }}</p>
      }
    </section>
  `,
  styles: '.dg-guidance { margin-block: .25rem 0; }',
})
export class GuidancePanelComponent {
  protected readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  /** The alerts to show, newest first. */
  readonly alerts = input<readonly DeliverabilityAlert[]>([]);
}
