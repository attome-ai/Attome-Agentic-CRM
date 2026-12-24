import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';

import type { PrecheckFinding, PrecheckReport } from './deliverability.service';

const COST: Record<PrecheckFinding['severity'], number> = { error: 40, warning: 15, info: 5 };

/**
 * The findings in the order they cost the score, the costliest first; equal
 * costs keep the server's order. Pure.
 */
export function orderFindings(findings: readonly PrecheckFinding[]): PrecheckFinding[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => COST[b.f.severity] - COST[a.f.severity] || a.i - b.i)
    .map(x => x.f);
}

/**
 * A send's pre-send check (roadmap E6-T10, E6-T13): the score out of 100,
 * whether it passes, and each finding with its guidance, costliest first.
 */
@Component({
  selector: 'xrm-deliverability-precheck',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StatusComponent, TranslatePipe],
  template: `
    <section [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'" aria-labelledby="dpc-title" data-testid="dpc">
      <h2 id="dpc-title">{{ 'marketingDeliverability.precheck' | translate }}</h2>
      @if (report(); as r) {
        <p class="dp-score" data-testid="dpc-score">
          <strong dir="ltr">{{ r.score }}/100</strong>
          <base-status [tone]="r.passed ? 'good' : 'danger'" [label]="(r.passed ? 'marketingDeliverability.passed' : 'marketingDeliverability.failed') | translate" />
        </p>
        @if (ordered().length) {
          <ul class="dp-findings">
            @for (f of ordered(); track $index) {
              <li data-testid="dpc-finding" [attr.data-code]="f.code">
                <base-status [tone]="f.severity === 'error' ? 'danger' : f.severity === 'warning' ? 'warning' : 'info'" [label]="'marketingDeliverability.severity.' + f.severity | translate" />
                <p>{{ f.guidance_key | translate }} @if (f.detail) { <span class="muted" dir="auto">{{ f.detail }}</span> }</p>
              </li>
            }
          </ul>
        }
      } @else {
        <p class="muted">{{ 'marketingDeliverability.noPrecheck' | translate }}</p>
      }
    </section>
  `,
  styles: [`
    .dp-score { display: flex; align-items: center; gap: .75rem; margin-block: .5rem 0; }
    .dp-score strong { font-size: var(--text-figure); font-variant-numeric: tabular-nums; }
    .dp-findings { display: grid; gap: .75rem; margin: 1rem 0 0; padding: 0; list-style: none; }
    .dp-findings p { margin: .25rem 0 0; }
  `],
})
export class PrecheckPanelComponent {
  protected readonly lang = inject(LangService);
  /** The check's answer; null before one has run. */
  readonly report = input<PrecheckReport | null>(null);
  protected readonly ordered = computed(() => orderFindings(this.report()?.findings ?? []));
}
