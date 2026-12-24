import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { SensitivityComponent } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { CatalogWords, assetLink } from './catalog-words';
import { ASSET_KINDS, type AssetKind, type CatalogAsset, type CatalogWanted, DataCatalogService, NARROWS, type Narrows } from './data-catalog.service';

const PAGE = 50;
/** Milliseconds after the last letter before the server is asked. */
const SETTLED = 300;
const LABELS = ['secret', 'health', 'financial', 'personal', 'public'];

/** Everything in the catalogue, found by its words and narrowed by kind, domain and sensitivity; the address holds the search. */
@Component({
  selector: 'xrm-catalog-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, SensitivityComponent, TranslatePipe],
  template: `
    <base-data-table testId="catalog" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                     [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [label]="'dataCatalog.title' | translate" [emptyHeading]="(narrowed() ? 'ui.nothingFound' : 'dataCatalog.none') | translate"
                     [emptyText]="narrowed() ? '' : ('dataCatalog.noneText' | translate)">
      <input tableFilter type="search" class="search" data-search dir="auto" [placeholder]="'dataCatalog.search' | translate" [attr.aria-label]="'dataCatalog.search' | translate"
             [value]="typed()" (input)="type($any($event.target).value)" />
      <ng-container tableFilter>
        @for (one of choices(); track one.key) {
          <select [attr.data-narrow]="one.key" [attr.aria-label]="'dataCatalog.by.' + one.key | translate" (change)="narrow(one.key, $any($event.target).value)">
            <option value="" [selected]="!one.chosen">{{ 'dataCatalog.every.' + one.key | translate }}</option>
            @for (option of one.options; track option.value) {
              <option [value]="option.value" [selected]="option.value === one.chosen">{{ option.name }} ({{ format.number(option.count) }})</option>
            }
          </select>
        }
      </ng-container>
      <ng-template [baseCell]="found.value()?.items" column="label" let-row>@if (row.label) { <xrm-sensitivity [label]="row.label" /> } @else { — }</ng-template>
      @if (narrowed()) { <button emptyAction type="button" class="btn" data-clear (click)="clear()">{{ 'ui.clearSearch' | translate }}</button> }
    </base-data-table>
  `,
})
export class CatalogListComponent {
  private readonly service = inject(DataCatalogService);
  private readonly lang = inject(LangService);
  private readonly types = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(CatalogWords);

  /** What is searched for, and what it is narrowed to. */
  readonly wanted = input.required<CatalogWanted>();

  protected readonly size = PAGE;
  protected readonly turn = signal(0);
  protected readonly page = linkedSignal({ source: this.wanted, computation: () => 1 });
  protected readonly found = answerTo(
    () => ({ wanted: this.wanted(), page: this.page(), turn: this.turn(), locale: this.lang.intlLocale() }),
    ({ wanted, page }) => this.service.find(wanted, page, PAGE));
  protected readonly narrowed = computed(() => Object.values(this.wanted()).some(Boolean));

  /** The last search this field put into the address. */
  private sent = '';
  private waiting?: ReturnType<typeof setTimeout>;
  /** What stands in the search field: the address's words, or what was typed since they were sent there. */
  protected readonly typed = linkedSignal<string, string>({
    source: () => this.wanted().q ?? '',
    computation: (q, before) => (before && q === this.sent ? before.value : q),
  });

  /** The names of the domains seen so far: one that nothing belongs to under the other choices is not in the answer. */
  private readonly domains = linkedSignal<ReadonlyMap<string, string>, ReadonlyMap<string, string>>({
    source: () => new Map(this.found.value()?.facets.domain.map(({ value, name }) => [value, name ?? ''])),
    computation: (names, before) => new Map([...before?.value ?? [], ...names]),
  });

  protected readonly choices = computed(() => NARROWS.flatMap(key => {
    const chosen = this.wanted()[key] ?? '';
    const counted = this.found.value()?.facets[key] ?? [];
    const options = counted.map(({ value, count }) => ({ value, count, name: this.optionName(key, value) }));
    if (chosen && !options.some(one => one.value === chosen)) options.push({ value: chosen, count: 0, name: this.optionName(key, chosen) });
    if (!options.length) return [];
    const order = (value: string) => (key === 'kind' ? ASSET_KINDS.indexOf(value as AssetKind) : LABELS.indexOf(value));
    options.sort((a, b) => (key === 'domain' ? 0 : order(a.value) - order(b.value)) || compareText(a.name, b.name, this.lang.intlLocale()));
    return [{ key, chosen, options }];
  }));

  protected readonly columns = computed<DataColumn<CatalogAsset>[]>(() => {
    const { words } = this;
    return [
      { key: 'name', label: words.say('name'), value: asset => words.name(asset), note: asset => words.brief(asset), link: asset => assetLink(asset.id) },
      { key: 'kind', label: words.say('by.kind'), value: asset => words.say(`kind.${asset.kind}`) },
      { key: 'belongs', label: words.say('belongs'), value: asset => this.belongs(asset) },
      { key: 'label', label: words.say('by.label') },
    ];
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.waiting));
  }

  protected type(text: string): void {
    this.typed.set(text);
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => {
      this.sent = text.trim();
      this.go({ q: this.sent || null }, true);
    }, SETTLED);
  }

  protected narrow(key: Narrows, value: string): void { this.go({ [key]: value || null }); }

  protected clear(): void {
    clearTimeout(this.waiting);
    this.go({ q: null, kind: null, domain: null, label: null });
  }

  private go(queryParams: CatalogWanted, replaceUrl = false): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge', replaceUrl });
  }

  private optionName(key: Narrows, value: string): string {
    if (key === 'domain') return this.domains().get(value) || this.words.say('by.domain');
    return key === 'kind' ? this.words.say(`kind.${value}`) : this.lang.translate(`sensitivity.${value}`);
  }

  /** The record type it is part of; a record type itself belongs to a domain. */
  private belongs({ parent_ref, domain_ref }: CatalogAsset): string {
    return parent_ref ? this.types.label(parent_ref) : this.domains().get(domain_ref ?? '') ?? '';
  }
}
