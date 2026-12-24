import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { definitionKind } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';

import { DefinitionNames } from '../definition-names';
import { OpenablePages } from '../openable-pages';
import { CatalogWords } from './catalog-words';
import { type AssetUse, type CatalogAsset, MOST_USES } from './data-catalog.service';

interface UseRow extends AssetUse { key: string }

/** The most fields named for one of the things that use a record type. */
const NAMED = 3;

/** The views, flows, dashboards and other definitions that use a thing of the catalogue. */
@Component({
  selector: 'xrm-asset-uses',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, DataTableComponent, RouterLink, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <h2>{{ 'dataCatalog.uses' | translate }}</h2>
    <base-data-table testId="catalog-uses" rowKey="key" [columns]="columns()" [rows]="rows()" [label]="'dataCatalog.uses' | translate"
                     [emptyHeading]="'dataCatalog.noUses' | translate" [emptyText]="'dataCatalog.noUsesText' | translate">
      @if (lineage(); as link) { <a tableFilter class="btn btn-sm" data-lineage [routerLink]="link | address">{{ 'dataCatalog.lineage' | translate }}</a> }
    </base-data-table>
    @if (uses().length >= most) { <p class="hint" data-more>{{ words.count('usesCut', most) }}</p> }
  `,
})
export class AssetUsesComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly fields = inject(FieldNames);
  private readonly pages = inject(OpenablePages);
  private readonly names = inject(DefinitionNames);
  protected readonly words = inject(CatalogWords);

  readonly asset = input.required<CatalogAsset>();
  readonly uses = input.required<readonly AssetUse[]>();

  protected readonly most = MOST_USES;
  protected readonly rows = computed<UseRow[]>(() => this.uses().map(use => ({ ...use, key: `${use.kind}:${use.id}` })));
  protected readonly lineage = computed(() => { const { node } = this.asset(); return node ? this.pages.only(`/xrm/admin/lineage?node=${encodeURIComponent(node)}`) : null; });

  protected readonly columns = computed<DataColumn<UseRow>[]>(() => {
    const { words } = this;
    const columns: DataColumn<UseRow>[] = [
      { key: 'name', label: words.say('name'), value: use => this.names.name(use), note: use => this.names.place(use), link: use => this.pages.only(this.names.address(use)) },
      { key: 'kind', label: words.say('by.kind'), value: use => definitionKind(this.lang, use.kind), choose: words.say('every.kind') },
      { key: 'since', label: words.say('since'), kind: 'day', wideOnly: true },
    ];
    // What a field, or its choices, is used for needs no list of fields.
    if (this.asset().kind === 'entity') columns.splice(2, 0, { key: 'parts', label: words.say('parts'), value: use => this.partsOf(use) });
    return columns;
  });

  private partsOf({ attributes, whole_entity }: AssetUse): string {
    if (!attributes.length) return whole_entity ? this.words.say('whole') : '';
    const names = attributes.slice(0, NAMED).map(field => this.fields.of(this.asset().ref, field));
    const more = attributes.length - names.length;
    return more ? this.words.say('andMore', { list: this.format.list(names), n: this.format.number(more) }) : this.format.list(names);
  }
}
