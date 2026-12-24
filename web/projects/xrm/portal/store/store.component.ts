import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { EMPTY, Subject, catchError, concatMap, forkJoin, map, tap } from 'rxjs';

import { type BasketRow, BasketTableComponent } from './basket-table.component';
import { ProductListComponent } from './product-list.component';
import { productName } from './products';
import { type QuickLine, parseQuickOrder } from './quick-order';
import { ShopOrdersComponent } from './shop-orders.component';
import { type Cart, StoreService } from './store.service';

const TABS = ['shop', 'quick', 'cart', 'orders'] as const;
type Tab = (typeof TABS)[number];

/** A new quantity of a product, worked out from how many are in the basket when its turn comes. */
interface Change {
  product: string;
  quantity: (held: number) => number;
}

/**
 * F7-T2 — a portal's shop for its signed-in members (`/p/:keyword/shop`): the
 * products on sale to their company at its prices, a quick order by product
 * code, the basket (which becomes an order, and says when that waits for an
 * approval), and the company's orders with how far each one is. Everything
 * goes through the portal's own shop routes; the server decides the account
 * and the prices.
 */
@Component({
  selector: 'xrm-portal-store',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BasketTableComponent, MessageComponent, PageHeaderComponent, ProductListComponent, ShopOrdersComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'portal-store' },
  template: `
    <base-page-header [heading]="'shop.title' | translate" [lead]="'shop.lead' | translate" />
    @if (closed()) {
      <div class="card" data-testid="ps-closed"><base-message kind="empty" icon="las la-store" [heading]="'shop.closed' | translate" [text]="'shop.closedText' | translate" /></div>
    } @else {
      <div role="tablist" [attr.aria-label]="'shop.title' | translate">
        @for (name of tabs; track name) {
          <button type="button" role="tab" [attr.aria-selected]="tab() === name" [attr.data-testid]="'ps-tab-' + name" (click)="show(name)">
            {{ 'shop.tab.' + name | translate }}@if (name === 'cart' && pieces()) { <span class="count">{{ format.number(pieces()) }}</span> }
          </button>
        }
      </div>
      @if (notice(); as said) { <p class="notice" data-tone="good" role="status" data-testid="ps-notice"><i class="las la-check-circle" aria-hidden="true"></i>{{ said | translate }}</p> }
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @switch (tab()) {
        @case ('shop') { <xrm-product-list members [keyword]="keyword()" [held]="held" (add)="put($event.item.product_id, $event.quantity)" /> }
        @case ('quick') {
          <form class="card field-stack" (submit)="$event.preventDefault(); quickOrder()">
            <div class="field">
              <label for="ps-quick">{{ 'shop.quick.label' | translate }}</label>
              <textarea id="ps-quick" dir="ltr" rows="8" spellcheck="false" data-testid="ps-quick" [attr.aria-invalid]="!!quickFault()"
                        [value]="quickText()" (input)="quickText.set($any($event.target).value)"></textarea>
              <span class="hint">{{ 'shop.quick.hint' | translate }}</span>
              @if (quickFault(); as fault) { <span class="field-error" role="alert" data-testid="ps-quick-fault">{{ fault }}</span> }
            </div>
            <div><button type="submit" class="btn-primary" [disabled]="busy() || !quickText().trim()">{{ 'shop.add' | translate }}</button></div>
          </form>
        }
        @case ('cart') {
          <section class="card">
            @if (!cart()) {
              <base-message kind="loading" [rows]="4" />
            } @else if (rows().length) {
              <xrm-basket-table data-testid="ps-cart" [rows]="rows()" [currency]="cart()!.currency" [total]="cart()!.total" [label]="'shop.totalBeforeVat' | translate"
                                (chosen)="change($event.id, $event.quantity)" />
              <form class="field-stack" (submit)="$event.preventDefault(); checkout()">
                <div class="field">
                  <label for="ps-coupon">{{ 'shop.coupon' | translate }}</label>
                  <input id="ps-coupon" dir="ltr" autocomplete="off" [value]="coupon()" (input)="coupon.set($any($event.target).value)" />
                  <span class="hint">{{ 'shop.couponHint' | translate }}</span>
                </div>
                @if (!cart()!.can_check_out) { <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'shop.offSaleHint' | translate }}</p> }
                <div><button type="submit" class="btn-primary" data-testid="ps-checkout" [disabled]="busy() || !cart()!.can_check_out">{{ (busy() ? 'shop.placing' : 'shop.place') | translate }}</button></div>
              </form>
            } @else {
              <base-message kind="empty" icon="las la-shopping-cart" [heading]="'shop.emptyBasket' | translate" [text]="'shop.emptyBasketText' | translate">
                <button type="button" class="btn" (click)="show('shop')">{{ 'shop.see' | translate }}</button>
              </base-message>
            }
          </section>
        }
        @case ('orders') {
          <xrm-shop-orders [keyword]="keyword()">
            <div class="card"><base-message kind="empty" icon="las la-box" [heading]="'shop.noOrders' | translate" [text]="'shop.noOrdersText' | translate" /></div>
          </xrm-shop-orders>
        }
      }
    }
  `,
  styles: `section form { margin-block-start: 1rem; } .field:has(#ps-coupon) { max-inline-size: 20rem; }`,
})
export class StoreComponent {
  private readonly store = inject(StoreService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);
  protected readonly tabs = TABS;

  /** The portal's keyword. */
  readonly keyword = input.required<string>();
  /** The person's session has ended. */
  readonly signedOut = output<void>();

  /** The open tab stands in the address, so a link or a reload opens it again. */
  private readonly named = toSignal(this.route.queryParamMap.pipe(map(query => query.get('tab'))));
  readonly tab = computed((): Tab => TABS.find(tab => tab === this.named()) ?? 'shop');

  readonly cart = signal<Cart | null>(null);
  /** The shop is off, or this person belongs to no company it sells to. */
  protected readonly closed = signal(false);
  readonly quickText = signal('');
  protected readonly quickFault = signal<string | null>(null);
  readonly coupon = signal('');
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);

  protected readonly pieces = computed(() => (this.cart()?.lines ?? []).reduce((sum, line) => sum + (Number(line.quantity) || 0), 0));
  protected readonly rows = computed(() => (this.cart()?.lines ?? []).map((line): BasketRow => ({
    id: line.product_id,
    name: productName(line, this.lang.isRtl()) || null,
    price: line.unit_price ?? null,
    quantity: Number(line.quantity) || 0,
    total: line.line_total ?? null,
  })));
  protected readonly held = (product: string) => Number(this.cart()?.lines.find(line => line.product_id === product)?.quantity ?? 0);

  /** One change of the basket after the other, each from what the last one left. */
  private readonly changes = new Subject<Change>();

  constructor() {
    effect(() => {
      const keyword = this.keyword();
      untracked(() => {
        this.cart.set(null);
        this.closed.set(false);
        this.store.cart(keyword).subscribe({ next: cart => this.cart.set(cart), error: (e: ApiError) => this.failed(e) });
      });
    });
    this.changes.pipe(concatMap(change => this.write(change)), takeUntilDestroyed()).subscribe();
  }

  protected show(tab: Tab): void {
    this.notice.set(null);
    this.error.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'shop' ? null : tab }, queryParamsHandling: 'merge' });
  }

  put(product: string, more: number): void {
    this.changes.next({ product, quantity: held => held + more });
  }

  change(product: string, quantity: number): void {
    this.changes.next({ product, quantity: () => quantity });
  }

  private write({ product, quantity }: Change) {
    this.error.set(null);
    return this.store.setLine(this.keyword(), product, quantity(this.held(product))).pipe(
      tap(cart => this.cart.set(cart)),
      catchError((e: ApiError) => {
        this.failed(e);
        return EMPTY;
      }),
    );
  }

  /** Puts every product whose code is on sale into the basket; the lines with any other code stay to be put right. */
  quickOrder(): void {
    this.notice.set(null);
    this.error.set(null);
    const { lines, bad } = parseQuickOrder(this.quickText());
    this.quickFault.set(bad === null ? null : this.lang.translate('shop.quick.badLine', { line: bad }));
    if (bad !== null || !lines.length || this.busy()) return;
    this.busy.set(true);
    forkJoin(lines.map(line => this.store.catalogue(this.keyword(), line.sku).pipe(
      map(found => ({ line, item: found.find(item => item.sku?.toLowerCase() === line.sku.toLowerCase()) })),
    ))).subscribe({
      next: found => {
        this.busy.set(false);
        const missing = found.filter(({ item }) => !item).map(({ line }) => line);
        for (const { item, line } of found) if (item) this.put(item.product_id, line.quantity);
        this.quickText.set(missing.map(({ sku, quantity }: QuickLine) => `${sku} ${quantity}`).join('\n'));
        if (missing.length) this.quickFault.set(this.lang.translate('shop.quick.notFound', { codes: this.format.list(missing.map(({ sku }) => sku)) }));
        if (missing.length < found.length) this.notice.set('shop.quick.added');
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  checkout(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.store.checkout(this.keyword(), this.coupon().trim()).subscribe({
      next: done => {
        this.busy.set(false);
        this.coupon.set('');
        this.cart.update(cart => cart && { ...cart, cart_id: null, lines: [], total: '0', can_check_out: false });
        this.show('orders');
        this.notice.set(done.needs_approval ? 'shop.waits' : 'shop.placed');
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  private failed(e: ApiError): void {
    this.busy.set(false);
    if (e.status === 401) this.signedOut.emit();
    else if (e.status === 404 && !this.cart()) this.closed.set(true);
    else this.error.set(this.lang.errorText(e));
  }
}
