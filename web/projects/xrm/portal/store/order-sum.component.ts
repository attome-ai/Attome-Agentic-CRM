import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';

/** What an order comes to, its amounts as decimals in text and before VAT up to the VAT itself. */
export interface OrderSum {
  subtotal: string;
  discount_total?: string;
  shipping: string;
  vat: string;
  total: string;
}

/** What an order comes to, line by line, so that its buyer can add it up. */
@Component({
  selector: 'xrm-order-sum',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <dl class="sums" data-sum>
      <dt>{{ 'shop.sum.products' | translate }}</dt><dd>{{ money(sum().subtotal) }}</dd>
      @if (discount()) { <dt>{{ 'shop.sum.discount' | translate }}</dt><dd>&minus;{{ money(sum().discount_total!) }}</dd> }
      <dt>{{ 'shop.sum.delivery' | translate }}</dt><dd>{{ money(sum().shipping) }}</dd>
      <dt>{{ 'shop.sum.vat' | translate }}</dt><dd>{{ money(sum().vat) }}</dd>
      <dt>{{ 'shop.sum.total' | translate }}</dt><dd data-total>{{ money(sum().total) }}</dd>
    </dl>
  `,
})
export class OrderSumComponent {
  private readonly format = inject(LocalFormat);

  readonly sum = input.required<OrderSum>();
  readonly currency = input<string | null | undefined>(null);
  protected readonly discount = computed(() => Number(this.sum().discount_total ?? 0) > 0);

  protected money(amount: string): string {
    return this.format.money(amount, this.currency(), true);
  }
}
