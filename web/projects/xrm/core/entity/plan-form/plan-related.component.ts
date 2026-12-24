import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
// Used only in the @defer block, so a form without lists does not load it.
import { RelatedGridComponent } from '@attome/xrm/core/entity/tabs';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { labelIn } from './plan';
import type { PlanRelated } from './plan';

/** A list of related records on a form: the ones whose lookup holds this record. */
@Component({
  selector: 'xrm-plan-related',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, RelatedGridComponent, TranslatePipe],
  template: `
    <h3 dir="auto">{{ name() }}</h3>
    @if (recordId()) {
      @defer (on viewport) {
        <xrm-related-grid [entityName]="list().entity" [filters]="links()" [allowCreate]="true" />
      } @placeholder {
        <base-message kind="loading" [rows]="3" />
      }
    } @else {
      <p class="muted">{{ 'xrmForm.saveBeforeList' | translate }}</p>
    }
  `,
  styles: [`
    :host { display: block; margin-block-start: 1.25rem; }
    :host(:first-child) { margin-block-start: 0; }
    h3 { margin: 0 0 .5rem; font-size: var(--text-section); font-weight: 600; }
  `],
})
export class PlanRelatedComponent {
  private readonly lang = inject(LangService);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);

  readonly list = input.required<PlanRelated>();
  /** The record on the form; none while a new one is being filled in. */
  readonly recordId = input<string | null>(null);

  protected readonly name = computed(() => {
    const { entity } = this.list();
    return labelIn(this.list(), this.lang.current(), key => this.lang.translate(key))
      || this.menu.listName(entity) || this.names.type(entity)?.name || '';
  });
  protected readonly links = computed(() => [{ field: this.list().via, value: this.recordId() ?? '' }]);
}
