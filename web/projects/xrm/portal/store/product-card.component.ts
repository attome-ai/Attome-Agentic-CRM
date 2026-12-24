import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe } from '@attome/base/ui';

import { shownPrice } from './blocks/store-basket';
import { productName } from './products';
import type { CatalogueItem, StockBadge } from './store.service';

/** How much of a product the shop has, in words with a colour. */
@Component({
  selector: 'xrm-stock-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `<span class="badge" [attr.data-tone]="tone()" data-stock>{{ 'shop.stock.' + stock() | translate }}</span>`,
})
export class StockBadgeComponent {
  readonly stock = input.required<StockBadge>();
  protected readonly tone = computed(() => ({ in_stock: 'good', low: 'warning', sold_out: null })[this.stock()]);
}

/**
 * One product of a shop: its name, its price and the VAT in it (or on top of
 * it, for a member who buys at prices before VAT), whether it can be had, and
 * the button that puts it into the basket. One with options asks which first.
 */
@Component({
  selector: 'xrm-product-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, RouterLink, StockBadgeComponent, TranslatePipe],
  host: { class: 'card' },
  template: `
    <h3 dir="auto">
      @if (opens(); as address) { <a class="cell-link" [routerLink]="$any(address | address)">{{ name() }}</a> } @else { {{ name() }} }
    </h3>
    @if (members() && item().sku) { <p class="row-note" dir="ltr">{{ item().sku }}</p> }
    <div>
      <p class="price" data-price>{{ format.money(price(), item().currency) }}</p>
      @if (item().vat; as vat) {
        <p class="row-note">{{ (members() ? 'shop.plusVat' : 'shop.vatIncluded') | translate: { vat: format.money(vat, item().currency) } }}</p>
      }
    </div>
    @if (item().stock; as stock) { <xrm-stock-badge [stock]="stock" /> }
    @if (options(); as count) { <p class="row-note" data-options>{{ 'shop.options' | translate: { count, n: format.number(count) } }}</p> }
    <div class="buy">
      @if (options()) {
        <button type="button" class="btn" data-choose [attr.aria-label]="('shop.choose' | translate) + ': ' + name()" (click)="choose.emit()">{{ 'shop.choose' | translate }}</button>
      } @else {
        <button type="button" class="btn" data-add [disabled]="item().stock === 'sold_out'" [attr.aria-label]="('shop.add' | translate) + ': ' + name()" (click)="add.emit()">
          <i class="las la-shopping-cart" aria-hidden="true"></i>{{ 'shop.add' | translate }}
        </button>
      }
      @if (held()) { <span class="row-note" data-held>{{ 'shop.held' | translate: { n: format.number(held()) } }}</span> }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; align-items: flex-start; gap: .5rem; }
    h3, p { margin: 0; }
    .price { font-size: var(--text-figure); font-weight: 600; }
    .buy { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; margin-block-start: auto; padding-block-start: .25rem; }
  `,
})
export class ProductCardComponent {
  protected readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);

  readonly item = input.required<CatalogueItem>();
  /** Where its name leads. */
  readonly opens = input<string | null>(null);
  /** How many options it comes in; none when 0. */
  readonly options = input(0);
  /** How many are in the basket already. */
  readonly held = input(0);
  /** The shopper is a member, who buys at prices before VAT and orders by product code. */
  readonly members = input(false, { transform: booleanAttribute });
  readonly add = output<void>();
  readonly choose = output<void>();

  protected readonly name = computed(() => productName(this.item(), this.lang.isRtl()));
  protected readonly price = computed(() => this.members() ? this.item().price : shownPrice(this.item()));
}
