import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';

/** What one side of a conflict rule names. */
export const CONFLICT_KINDS = ['role', 'privilege', 'set'] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

/** One side of a rule: a role, a permission or a permission set, found by name. */
@Component({
  selector: 'xrm-conflict-side',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  template: `
    <fieldset class="bare field-stack">
      <legend>{{ heading() }}</legend>
      <label class="field"><span>{{ 'roleConflicts.kind' | translate }}</span>
        <select data-kind (change)="kind.set($any($event.target).value); ref.set(null)">
          @for (one of kinds; track one) { <option [value]="one" [selected]="kind() === one">{{ 'roleConflicts.kinds.' + one | translate }}</option> }
        </select></label>
      <div class="field"><label [for]="'conflict-' + side()">{{ 'roleConflicts.which' | translate }}</label>
        <base-combo [inputId]="'conflict-' + side()" [testId]="'conflict-' + side()" [options]="options()" [(value)]="ref" [placeholder]="'roleConflicts.choose' | translate" /></div>
    </fieldset>
  `,
})
export class ConflictSideComponent {
  readonly side = input.required<string>();
  readonly heading = input.required<string>();
  readonly choices = input.required<Readonly<Record<ConflictKind, ComboOption[]>>>();
  readonly kind = model<ConflictKind>('role');
  readonly ref = model<string | null>(null);

  protected readonly kinds = CONFLICT_KINDS;
  protected readonly options = computed(() => this.choices()[this.kind()]);
}
