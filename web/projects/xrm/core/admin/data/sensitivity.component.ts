import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import type { Tone } from '@attome/base/ui';

const TONES: Readonly<Record<string, Tone>> = { secret: 'danger', health: 'danger', financial: 'warning', personal: 'warning' };

/** Who may see what a field holds: `<xrm-sensitivity [label]="field.label" />`. Without a label it is open to everybody at work. */
@Component({
  selector: 'xrm-sensitivity',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `<span class="badge" [attr.data-tone]="tone()">{{ 'sensitivity.' + (label() || 'internal') | translate }}</span>`,
})
export class SensitivityComponent {
  readonly label = input<string | null>();
  protected readonly tone = computed(() => TONES[this.label() ?? ''] ?? null);
}
