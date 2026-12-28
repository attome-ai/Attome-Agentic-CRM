import { Signal, computed, inject } from '@angular/core';
import { CurrencyService, SdkService } from '@attome/base';
import type { LineRules, RecordValues } from '@attome/xrm/core/entity/data';
import { map, tap } from 'rxjs';

import { VatRates } from './vat';

/** What a product costs a customer today (`GET /api/v1/sales/products/{id}/price`). */
interface ProductPrice { unit_price: string | null; vat_category: string; vat_rate: string | null }

/** Asks for the price and the VAT of a line's product, for the customer and in the currency of the document. */
export function productPrice(document: Signal<RecordValues>): NonNullable<LineRules['known']> {
  const [sdk, currencies, vat] = [inject(SdkService), inject(CurrencyService), inject(VatRates)];
  const account = computed(() => { const id = document()['account_ref']; return typeof id === 'string' && id ? id : undefined; });
  const currency = computed(() => { const code = document()['currency']; return typeof code === 'string' && code ? code : currencies.baseCurrency(); });
  return {
    field: 'product_ref',
    fills: ['unit_price', 'vat_category'],
    // A price list may have a lower price for more of them.
    also: ['quantity'],
    about: computed(() => `${account()} ${currency()}`),
    ask: line => {
      const quantity = Number(line['quantity']);
      const query = { account: account(), currency: currency(), quantity: quantity > 0 ? String(quantity) : undefined };
      return sdk.get<ProductPrice>(`/api/v1/sales/products/${encodeURIComponent(String(line['product_ref']))}/price`, { query }).pipe(
        tap(price => { if (price.vat_rate !== null) vat.tell(price.vat_category, price.vat_rate); }),
        map(price => price.unit_price === null
          ? { values: { vat_category: price.vat_category }, missing: { unit_price: 'no_price' } }
          : { values: { vat_category: price.vat_category, unit_price: Number(price.unit_price) } }),
      );
    },
  };
}
