import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import { type Reach, RightsWords } from './levels';

/** How far a right reaches: the darker, the further. */
@Component({
  selector: 'xrm-reach',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  host: { '[attr.data-reach]': 'reach().like ? "like" : reach().level === null ? "no" : reach().level === 0 && reach().own !== "no" ? "own" : reach().level' },
  template: `{{ words.of(reach()) }}@if (reach().some) {&ngsp;<i class="las la-filter" role="img" [title]="'rights.some' | translate" [attr.aria-label]="'rights.some' | translate"></i>}`,
  styles: `
    :host { background: color-mix(in srgb, var(--color-accent) var(--reach, 0%), var(--color-surface)); border-radius: var(--radius); display: inline-block; font-size: var(--text-label); font-weight: 600; min-inline-size: 4.5rem; padding: .125rem .5rem; text-align: center; white-space: nowrap; }
    :host([data-reach='0']) { box-shadow: inset 0 0 0 1px var(--color-border); }
    :host([data-reach='own']) { --reach: 10%; }
    :host([data-reach='1']) { --reach: 20%; }
    :host([data-reach='2']) { --reach: 36%; }
    :host([data-reach='3']) { background: var(--color-accent); color: var(--color-on-accent, #fff); }
    :host([data-reach='no']), :host([data-reach='like']) { background: none; color: var(--color-text-secondary); font-weight: 400; }
  `,
})
export class ReachComponent {
  protected readonly words = inject(RightsWords);
  readonly reach = input.required<Reach>();
}
