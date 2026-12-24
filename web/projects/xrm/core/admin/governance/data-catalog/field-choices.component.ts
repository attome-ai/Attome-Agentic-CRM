import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import type { FieldProfile } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';

import { CatalogWords } from './catalog-words';

interface ChoiceRow { value: string; name: string; count: number | null }

/** The choices a field offers and, once its records were counted, how many hold each of them. */
@Component({
  selector: 'xrm-field-choices',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <h2>{{ 'dataCatalog.choices' | translate }}</h2>
    <base-data-table testId="catalog-choices" rowKey="value" [columns]="columns()" [rows]="rows()" [label]="'dataCatalog.choices' | translate" />
  `,
})
export class FieldChoicesComponent {
  private readonly fields = inject(FieldNames);
  private readonly words = inject(CatalogWords);

  readonly entity = input.required<string>();
  readonly field = input.required<string>();
  readonly choices = input.required<readonly string[]>();
  readonly profile = input<FieldProfile | null>(null);

  /** How many records hold a value; null without counts, or where only the most common ones were counted. */
  private readonly counts = computed(() => {
    const profile = this.profile();
    if (!profile || profile.masked) return null;
    const known = new Map(profile.top_values.map(({ value, count }) => [value, count]));
    const all = !profile.distinct_is_lower_bound && profile.distinct_count <= known.size;
    return (value: string): number | null => known.get(value) ?? (all ? 0 : null);
  });

  protected readonly rows = computed<ChoiceRow[]>(() => this.choices().map(value => ({
    value, name: this.fields.choice(this.entity(), this.field(), value), count: this.counts()?.(value) ?? null,
  })));

  protected readonly columns = computed<DataColumn<ChoiceRow>[]>(() => [
    { key: 'name', label: this.words.say('choice') },
    ...(this.counts() ? [{ key: 'count', label: this.words.say('figure.records'), kind: 'number' as const }] : []),
  ]);
}
