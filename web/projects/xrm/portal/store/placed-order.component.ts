import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';

import type { PlacedOrder } from './blocks/store-basket';
import { OrderSumComponent } from './order-sum.component';

/** The order a guest placed: its number, what it comes to, and how it is paid. */
@Component({
  selector: 'xrm-placed-order',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OrderSumComponent, TranslatePipe],
  host: { class: 'card', 'data-testid': 'placed-order' },
  template: `
    <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'shop.placed' | translate }}</p>
    @if (order().order_number; as number) { <p>{{ 'shop.orderNumber' | translate }} <strong dir="ltr" data-order-number>{{ number }}</strong></p> }
    <xrm-order-sum [sum]="order()" [currency]="order().currency" />
    <p class="muted" data-paying>{{ paying() | translate: { total: format.money(order().total, order().currency, true) } }}</p>
    @if (order().payment_url; as url) { <a class="btn-primary" [href]="url" data-pay>{{ 'shop.payNow' | translate }}</a> }
  `,
  styles: `:host { display: grid; justify-items: start; gap: 1rem; } :host > p { margin: 0; } xrm-order-sum { inline-size: 100%; }`,
})
export class PlacedOrderComponent {
  protected readonly format = inject(LocalFormat);
  readonly order = input.required<PlacedOrder>();

  protected readonly paying = computed(() => {
    const { cash, payment_url } = this.order();
    return cash ? 'shop.payOnDelivery' : payment_url ? 'shop.payText' : 'shop.payLater';
  });
}
