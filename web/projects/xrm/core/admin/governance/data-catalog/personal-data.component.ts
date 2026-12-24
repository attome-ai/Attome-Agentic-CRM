import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { SensitivityComponent } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { DefinitionNames } from '../definition-names';
import { CatalogWords, assetLink } from './catalog-words';
import { DataCatalogService, type PersonalField } from './data-catalog.service';

const PAGE = 50;
/** The most definitions named beside a field. */
const NAMED = 3;

interface PersonalRow extends PersonalField { key: string }

/** The fields that hold something about people, and what uses each of them. */
@Component({
  selector: 'xrm-personal-data',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, SensitivityComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <p class="muted">{{ 'dataCatalog.personalLead' | translate }}</p>
    <base-data-table testId="personal-data" rowKey="key" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                     [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [label]="'dataCatalog.tab.personal' | translate" [emptyHeading]="'dataCatalog.noPersonal' | translate" [emptyText]="'dataCatalog.noPersonalText' | translate">
      <ng-template [baseCell]="rows()" column="label" let-row><xrm-sensitivity [label]="row.label" /></ng-template>
    </base-data-table>
  `,
})
export class PersonalDataComponent {
  private readonly service = inject(DataCatalogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(CatalogWords);
  private readonly names = inject(DefinitionNames);

  protected readonly size = PAGE;
  protected readonly page = signal(1);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ page: this.page(), turn: this.turn(), locale: this.lang.intlLocale() }), ({ page }) => this.service.personal(page, PAGE));
  protected readonly rows = computed<PersonalRow[] | null>(() => this.found.value()?.items.map(one => ({ ...one, key: `${one.entity}.${one.attribute}` })) ?? null);

  protected readonly columns = computed<DataColumn<PersonalRow>[]>(() => {
    const { words } = this;
    return [
      { key: 'attribute_name', label: words.say('kind.attribute'), link: row => assetLink(row.asset_id) },
      { key: 'entity_name', label: words.say('kind.entity') },
      { key: 'label', label: words.say('by.label') },
      { key: 'used_by', label: words.say('uses'), value: row => (row.used_by.length ? words.count('usedBy', row.used_by.length) : words.say('noUses')), note: row => this.named(row) },
    ];
  });

  private named({ used_by }: PersonalField): string {
    const names = used_by.slice(0, NAMED).map(use => this.names.name(use));
    const more = used_by.length - names.length;
    return more ? this.words.say('andMore', { list: this.format.list(names), n: this.format.number(more) }) : this.format.list(names);
  }
}
