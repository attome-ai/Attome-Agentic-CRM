import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';

import { shownPrice } from './blocks/store-basket';
import { StockBadgeComponent } from './product-card.component';
import { variantGroup, variantName } from './products';
import type { CatalogueItem } from './store.service';

/** How many of a product somebody puts into the basket. */
export interface Added {
  item: CatalogueItem;
  quantity: number;
}

let nextField = 0;

/** One product by itself: its price with the VAT, the options it comes in, and how many go into the basket. */
@Component({
  selector: 'xrm-product-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StockBadgeComponent, TranslatePipe],
  template: `
    @let shown = chosen();
    @if (shown.sku) { <p class="row-note" dir="ltr">{{ shown.sku }}</p> }
    <div>
      <p class="price" data-price>{{ format.money(members() ? shown.price : gross(shown), shown.currency) }}</p>
      @if (shown.vat; as vat) {
        <p class="row-note" data-vat>{{ (members() ? 'shop.plusVat' : 'shop.priceParts') | translate: { net: format.money(shown.price, shown.currency), vat: format.money(vat, shown.currency) } }}</p>
      }
    </div>
    @if (shown.stock; as stock) { <xrm-stock-badge [stock]="stock" /> }
    @if (group().length) {
      <div class="field" data-variants>
        <span [id]="field + '-options'">{{ 'shop.variants' | translate }}</span>
        <div class="choice-cards" role="radiogroup" [attr.aria-labelledby]="field + '-options'">
          @for (option of group(); track option.product_id) {
            <label>
              <input type="radio" [name]="field" [checked]="option.product_id === shown.product_id" [disabled]="option.stock === 'sold_out'" (change)="chosen.set(option)" />
              <span dir="auto">{{ optionName(option) }}</span>
              @if (option.stock === 'sold_out') { <span class="hint">{{ 'shop.stock.sold_out' | translate }}</span> }
            </label>
          }
        </div>
      </div>
    }
    <form class="buy" (submit)="$event.preventDefault(); put()">
      <label class="inline-field">{{ 'shop.quantity' | translate }}
        <input type="number" min="1" step="1" inputmode="numeric" required data-quantity [value]="quantity()" (input)="quantity.set(+$any($event.target).value)" />
      </label>
      <button type="submit" class="btn-primary" data-add [disabled]="shown.stock === 'sold_out' || !(quantity() >= 1)">
        <i class="las la-shopping-cart" aria-hidden="true"></i>{{ 'shop.add' | translate }}
      </button>
    </form>
  `,
  styles: `
    :host { display: grid; justify-items: start; gap: .75rem; }
    p { margin: 0; }
    .price { font-size: var(--text-figure); font-weight: 600; }
    [data-variants] { inline-size: 100%; }
    .buy { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
    .buy input { inline-size: 5rem; }
  `,
})
export class ProductDetailComponent {
  protected readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);

  readonly item = input.required<CatalogueItem>();
  /** Every product on sale, which its other options are among. */
  readonly all = input<readonly CatalogueItem[]>([]);
  readonly members = input(false, { transform: booleanAttribute });
  readonly add = output<Added>();

  protected readonly field = `product-${++nextField}`;
  protected readonly group = computed(() => variantGroup(this.all(), this.item()));
  /** The option somebody chose; the product itself first, unless only its options can be had. */
  readonly chosen = linkedSignal(() => {
    const item = this.item();
    return item.stock === 'sold_out' ? this.group().find(option => option.stock !== 'sold_out') ?? item : item;
  });
  readonly quantity = linkedSignal({ source: () => this.item().product_id, computation: () => 1 });
  protected readonly gross = shownPrice;

  protected optionName(option: CatalogueItem): string {
    return variantName(option, this.lang.isRtl());
  }

  protected put(): void {
    if (this.quantity() >= 1) this.add.emit({ item: this.chosen(), quantity: Math.floor(this.quantity()) });
  }
}
