import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export interface ChoicePillStyle {
  color?: string | null;
  icon?: string | null;
}

/**
 * One value of a choice field: plain text, or a chip when its builder gave
 * the value a colour or an icon (`ChoiceOptions.choice_styles`). A dot stands
 * in for a missing icon, so the colour is never the only sign.
 *
 *   <xrm-choice-pill value="Outbound" [style]="{ color: '#22c55e', icon: 'las la-arrow-up' }" />
 */
@Component({
  selector: 'xrm-choice-pill',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './choice-pill.component.css',
  templateUrl: './choice-pill.component.html',
})
export class ChoicePillComponent {
  readonly value = input.required<string>();
  /** What a person reads; the stored value when absent. */
  readonly label = input<string | null>(null);
  readonly style = input<ChoicePillStyle | null | undefined>(null);

  protected tint(): string | null {
    const color = this.style()?.color;
    return color ? `color-mix(in srgb, ${color} 16%, transparent)` : null;
  }
}
