import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { Announcer, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map, of } from 'rxjs';

import { type BasketRow, BasketTableComponent } from '../basket-table.component';
import { PlacedOrderComponent } from '../placed-order.component';
import { type Added, ProductDetailComponent } from '../product-detail.component';
import { ProductListComponent } from '../product-list.component';
import { basketName, productName } from '../products';
import { ShopOrdersComponent } from '../shop-orders.component';
import { basketTotal, lineTotal } from './store-basket';
import { StoreBlockDirective } from './store-block.directive';

/**
 * F8-T10 — `store.product_grid`: the products a guest may buy, each with its
 * price including VAT, the VAT in it, its stock badge, and a way into the
 * basket (not for a sold-out one). `props.search` shows only the products it
 * finds; `props.detail_page` makes each name a link to that page with
 * `?product=`.
 */
@Component({
  selector: 'xrm-store-product-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProductListComponent],
  host: { 'data-testid': 'store-product-grid' },
  template: `<xrm-product-list [keyword]="keyword()" [only]="written('search')" [page]="page()" [held]="held" (add)="put($event)" />`,
})
export class StoreProductGridComponent extends StoreBlockDirective {
  protected readonly held = (product: string) => this.basket.held(product);
  protected readonly page = computed(() => /^[a-z0-9-]+$/.exec(this.written('detail_page'))?.[0] ?? null);

  protected put({ item, quantity }: Added): void {
    this.basket.add(item, basketName(item, this.lang.isRtl()), quantity);
  }
}

/**
 * F8-T10 — `store.product_detail`: one product (`?product=` in the address,
 * else `props.product_id`) with its price including VAT and the VAT amount,
 * its stock badge, its options, and how many go into the basket.
 */
@Component({
  selector: 'xrm-store-product-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ProductDetailComponent, TranslatePipe],
  host: { class: 'card', 'data-testid': 'store-product-detail' },
  template: `
    @if (item(); as product) {
      <h2 dir="auto">{{ nameOf(product) }}</h2>
      <xrm-product-detail [item]="product" [all]="products.value() ?? []" (add)="put($event)" />
      @if (inBasket(); as count) { <p class="muted" data-held>{{ 'shop.held' | translate: { n: format.number(count) } }}</p> }
    } @else if (products.error(); as text) {
      <base-message kind="error" [text]="text" [canRetry]="false" />
    } @else if (products.value() || !wanted()) {
      <base-message kind="empty" icon="las la-box" [heading]="'shop.noProduct' | translate" [text]="'shop.noProductText' | translate" />
    } @else {
      <base-message kind="loading" [rows]="4" />
    }
  `,
  styles: `:host { display: block; } .muted { margin: .75rem 0 0; }`,
})
export class StoreProductDetailComponent extends StoreBlockDirective {
  private readonly announcer = inject(Announcer);
  private readonly address = toSignal(inject(ActivatedRoute, { optional: true })?.queryParamMap.pipe(map(query => query.get('product'))) ?? of(null));

  protected readonly wanted = computed(() => this.address() || this.written('product_id'));
  protected readonly products = answerTo(() => this.wanted() ? this.keyword() : null, keyword => this.store.guestCatalogue(keyword));
  protected readonly item = computed(() => this.products.value()?.find(product => product.product_id === this.wanted()) ?? null);
  /** How many of it are in the basket, whichever option. */
  protected readonly inBasket = computed(() => {
    const item = this.item();
    const root = item?.variant_of ?? item?.product_id;
    return (this.products.value() ?? []).filter(one => one.product_id === root || one.variant_of === root)
      .reduce((sum, one) => sum + this.basket.held(one.product_id), 0);
  });

  protected nameOf(item: Parameters<typeof productName>[0]): string {
    return productName(item, this.lang.isRtl());
  }

  protected put({ item, quantity }: Added): void {
    const name = basketName(item, this.lang.isRtl());
    this.basket.add(item, name, quantity);
    this.announcer.announce(this.lang.translate('shop.added', { name }));
  }
}

/** F8-T10 — `store.cart`: the guest's basket: quantities, removal and the total including VAT. */
@Component({
  selector: 'xrm-store-cart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BasketTableComponent, MessageComponent, TranslatePipe],
  host: { class: 'card', 'data-testid': 'store-cart' },
  template: `
    @if (rows().length) {
      <xrm-basket-table [rows]="rows()" [currency]="basket.currency()" [total]="total()" [label]="'shop.totalWithVat' | translate" (chosen)="basket.set($event.id, $event.quantity)" />
    } @else {
      <base-message kind="empty" icon="las la-shopping-cart" [heading]="'shop.emptyBasket' | translate" [text]="'shop.emptyBasketText' | translate" />
    }
  `,
  styles: `:host { display: block; }`,
})
export class StoreCartComponent extends StoreBlockDirective {
  protected readonly rows = computed(() => this.basket.lines().map((line): BasketRow => ({
    id: line.product_id, name: line.name, price: line.unit, quantity: line.quantity, total: lineTotal(line.unit, line.quantity),
  })));
  protected readonly total = computed(() => basketTotal(this.basket.lines()));
}

/**
 * F8-T10 — `store.order_status`: the order this tab placed as a guest, and,
 * for a signed-in member, their company's orders with each one's shipping
 * progress (F6-T15).
 */
@Component({
  selector: 'xrm-store-order-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PlacedOrderComponent, ShopOrdersComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'store-order-status' },
  template: `
    @if (basket.lastOrder(); as order) { <xrm-placed-order [order]="order" /> }
    <xrm-shop-orders [keyword]="keyword()">
      @if (!basket.lastOrder()) {
        <div class="card"><base-message kind="empty" icon="las la-box" [heading]="'shop.noOrderHere' | translate" [text]="'shop.noOrderHereText' | translate" /></div>
      }
    </xrm-shop-orders>
  `,
})
export class StoreOrderStatusComponent extends StoreBlockDirective {}
