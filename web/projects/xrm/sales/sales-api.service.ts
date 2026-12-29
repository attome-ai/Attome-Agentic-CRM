import { inject, Injectable } from '@angular/core';
import { SdkService } from '@attome/base';
import { map, Observable } from 'rxjs';

/** One opportunity line (`GET /api/v1/sales/opportunities/{id}/lines`); amounts are decimal text. */
export interface SalesLine {
  id: string;
  product_ref: string | null;
  name: string | null;
  quantity: string | null;
  list_price: string | null;
  sales_price: string | null;
  discount_percent: string | null;
  discount_amount: string | null;
  line_total: string | null;
  line_kind: string | null;
  recurrence: string | null;
  term_months: string | null;
  /** Present only for a caller whose field security shows the cost. */
  unit_cost?: string | null;
}

/** What a line write changed on the opportunity. */
export interface SalesLinesChanged {
  opportunity_id: string;
  line_id: string | null;
  one_time_total: string;
  recurring_annual: string;
  total_contract_value: string;
}

/** A line as it is stored; numbers are decimal text, and what is left out is empty. */
export interface SalesLineRow {
  /** None for a new line. */
  id?: string;
  product_ref: string;
  quantity?: string;
  sales_price?: string;
  discount_percent?: string;
  discount_amount?: string;
  line_kind: 'one_time' | 'recurring';
  recurrence?: string;
  term_months?: number;
}

/** All lines of an opportunity, in their order. One that is not among them is removed. */
export interface SalesLinesBody {
  lines: SalesLineRow[];
  price_list_ref?: string;
  deal_discount_percent?: string;
}

/** A product a line can use, from the opportunity's price list. */
export interface ProductPrice {
  product_id: string;
  name: string | null;
  name_ar: string | null;
  sku: string | null;
  list_price: string | null;
}

/** What the credit panel reads of the opportunity itself. */
export interface OpportunityHead {
  row_version: number;
  data: Record<string, unknown>;
}

/** D6-T10: the opportunity line routes (D6-T4) and the product picker (D6-T5). */
@Injectable({ providedIn: 'root' })
export class SalesApiService {
  private readonly sdk = inject(SdkService);

  /** The opportunity's row (its `row_version`, currency and price list). */
  opportunity(id: string): Observable<OpportunityHead> {
    return this.sdk.get<OpportunityHead>(`/api/v1/opportunity/${encodeURIComponent(id)}`);
  }

  lines(opportunity: string): Observable<SalesLine[]> {
    return this.sdk
      .get<{ items: SalesLine[] }>(`/api/v1/sales/opportunities/${encodeURIComponent(opportunity)}/lines`, { query: {
        page_size: '500',
      } })
      .pipe(map(r => r.items ?? []));
  }

  saveLines(opportunity: string, rowVersion: number, body: SalesLinesBody): Observable<SalesLinesChanged> {
    return this.sdk.put<SalesLinesChanged>(`/api/v1/sales/opportunities/${encodeURIComponent(opportunity)}/lines`, { body, ifMatch: rowVersion });
  }

  /** The products of a price list by their name, or one of them. */
  products(priceList: string, which: { q?: string; product?: string }): Observable<ProductPrice[]> {
    return this.sdk
      .get<{ items: ProductPrice[] }>(`/api/v1/sales/price-lists/${encodeURIComponent(priceList)}/products`, { query: { ...which, page_size: '20' } })
      .pipe(map(r => r.items ?? []));
  }

  /** Replaces the opportunity's lines with those of its primary quote. */
  takeQuoteLines(opportunity: string): Observable<unknown> {
    return this.sdk.post(`/api/v1/sales/opportunities/${encodeURIComponent(opportunity)}/sync`, { body: { direction: 'from_quote', force: true } });
  }
}
