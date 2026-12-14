import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { DuplicateNotice } from '@attome/xrm/core/entity/data';
import { DuplicateBannerComponent } from '@attome/xrm/core/entity/duplicates';

/**
 * AA14-T6: the base form's duplicate banner, loaded once the form has
 * rendered (or at once when a save comes back with a duplicate notice).
 * A component of its own because specs override `XrmBaseFormComponent`,
 * and TestBed refuses an overridden component that has `@defer`
 * dependencies.
 */
@Component({
  selector: 'xrm-duplicate-banner-slot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DuplicateBannerComponent],
  template: `
    @defer (on idle; when notice()) {
      <xrm-duplicate-banner [entity]="entity()" [recordId]="recordId()" [notice]="notice()"
                            (saveWithReason)="saveWithReason.emit($event)" (changed)="changed.emit()" />
    }
  `,
})
export class DuplicateBannerSlotComponent {
  readonly entity = input.required<string>();
  readonly recordId = input<string | null>(null);
  readonly notice = input<DuplicateNotice | null>(null);
  readonly saveWithReason = output<string>();
  readonly changed = output<void>();
}
