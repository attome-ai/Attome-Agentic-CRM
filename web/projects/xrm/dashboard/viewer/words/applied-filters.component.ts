import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ConditionWords } from '@attome/xrm/core/entity/list';
import type { QueryFilter } from '@attome/xrm/core/query/data';
import type { WidgetRecordsResponse } from '@attome/xrm/dashboard/data';
import type { TypeWords } from './type-words';

type Applied = WidgetRecordsResponse['applied_filters'][number];

/** The conditions a number was counted under, each as a person says it. */
@Component({
  selector: 'xrm-applied-filters',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <ul class="chip-list" [attr.aria-label]="'dashboard.explain.filters' | translate">
      @for (one of said(); track $index) {
        <li class="chip" [attr.data-field]="one.field">
          <span dir="auto">{{ one.name }}: <strong>{{ one.text }}</strong></span>
          @if (one.origin !== 'definition') { <span class="muted">({{ 'dashboard.explain.origin.' + one.origin | translate }})</span> }
        </li>
      }
    </ul>
  `,
})
export class AppliedFiltersComponent {
  private readonly words = inject(ConditionWords);

  readonly filters = input.required<readonly Applied[]>();
  readonly type = input.required<TypeWords>();

  protected readonly said = computed(() => this.filters().map(({ filter, origin }) => ({
    field: filter.field,
    origin: origin.kind,
    text: this.words.of({ field: filter.field, saved: filter as QueryFilter }, this.type().fields().get(filter.field)).text,
    name: this.type().label(filter.field),
  })));
}
