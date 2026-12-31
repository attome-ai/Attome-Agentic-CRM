import { Injectable, computed, inject, signal } from '@angular/core';
import { CurrencyService, Exact } from '@attome/base';

import type { CatalogueItem, GuestOrder } from '../store.service';

/** One basket line: a product, how many, and its price for one. Prices are decimals in text. */
export interface BasketLine {
  product_id: string;
  name: string;
  quantity: number;
  /** With VAT, as the shopper sees it. */
  unit: string;
  /** Without VAT, as delivery is worked out. */
  net: string;
  currency: string;
}

/** An order placed as a guest, and whether it is paid in cash on delivery. */
export interface PlacedOrder extends GuestOrder {
  cash: boolean;
}

/** What `quantity` of something that costs `unit` come to, in the currency's `places` decimals: the price of one may be finer. Pure. */
export function lineTotal(unit: string, quantity: number, places: number): string {
  return Exact.of(unit).times(Exact.of(quantity)).round(places).toString();
}

/** The price a shopper sees for one: with VAT when the API gives it. Pure. */
export function shownPrice(item: CatalogueItem): string {
  return item.price_with_vat ?? item.price;
}

/**
 * F8-T10: a guest's basket in one portal, shared by the store blocks of a
 * page (the grid and the detail add to it, the cart and the checkout read
 * it) and kept for the browser tab in session storage. It holds products
 * and quantities with the price last shown; the server prices the order
 * again at checkout and never takes a price from here.
 */
@Injectable({ providedIn: 'root' })
export class StoreBasket {
  private readonly currencies = inject(CurrencyService);

  readonly lines = signal<readonly BasketLine[]>([]);
  readonly currency = computed(() => this.lines()[0]?.currency ?? null);
  /** What it comes to with VAT, and without it. */
  readonly total = computed(() => this.sum('unit'));
  readonly net = computed(() => this.sum('net'));
  /** The order placed last in this tab, for the order status block. */
  readonly lastOrder = signal<PlacedOrder | null>(null);
  private keyword: string | null = null;

  /** Switches to `keyword`'s basket, reading it back from the tab's storage. */
  open(keyword: string): void {
    if (this.keyword === keyword) return;
    this.keyword = keyword;
    const saved = this.read(`attome-store:${keyword}:basket`);
    this.lines.set(Array.isArray(saved) ? (saved as BasketLine[]) : []);
    this.lastOrder.set(this.read(`attome-store:${keyword}:order`) as PlacedOrder | null);
  }

  /** What a line comes to, with VAT. */
  amount({ unit, quantity }: BasketLine): string {
    return lineTotal(unit, quantity, this.currencies.decimals(this.currency()));
  }

  /** How many of a product are in it. */
  held(product: string): number {
    return this.lines().find(line => line.product_id === product)?.quantity ?? 0;
  }

  add(item: CatalogueItem, name: string, quantity = 1): void {
    this.set(item.product_id, this.held(item.product_id) + quantity, {
      product_id: item.product_id, name, quantity: 0, unit: shownPrice(item), net: item.price, currency: item.currency,
    });
  }

  /** Sets a line's quantity; 0 removes it. */
  set(product: string, quantity: number, line?: BasketLine): void {
    const q = Number.isFinite(quantity) ? Math.max(0, Math.floor(quantity)) : 0;
    const existing = this.lines().some(l => l.product_id === product);
    if (q === 0) this.lines.update(list => list.filter(l => l.product_id !== product));
    else if (existing) this.lines.update(list => list.map(l => (l.product_id === product ? { ...l, quantity: q } : l)));
    else if (line) this.lines.update(list => [...list, { ...line, quantity: q }]);
    this.save();
  }

  placed(order: GuestOrder, cash: boolean): void {
    const currency = order.currency ?? this.currency();
    this.lines.set([]);
    this.lastOrder.set({ ...order, currency, cash });
    this.save();
  }

  private sum(price: 'unit' | 'net'): string {
    const places = this.currencies.decimals(this.currency());
    return Exact.sum(this.lines().map(line => Exact.of(lineTotal(line[price], line.quantity, places)))).toString();
  }

  private save(): void {
    if (!this.keyword) return;
    try {
      sessionStorage.setItem(`attome-store:${this.keyword}:basket`, JSON.stringify(this.lines()));
      sessionStorage.setItem(`attome-store:${this.keyword}:order`, JSON.stringify(this.lastOrder()));
    } catch {
      // Storage off (private window): the basket lasts for the page only.
    }
  }

  private read(key: string): unknown {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}
