import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Announcer, type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { EMPTY, Observable, Subject, catchError, concatMap, defer, from, map, mergeMap, of, tap, throwError, toArray } from 'rxjs';

import { type BasketRow, BasketTableComponent } from './basket-table.component';
import type { Added } from './product-detail.component';
import { ProductListComponent } from './product-list.component';
import { basketName, productName } from './products';
import { type QuickLine, parseQuickOrder } from './quick-order';
import { ShopOrdersComponent } from './shop-orders.component';
import { type Cart, type CatalogueItem, StoreService } from './store.service';

const TABS = ['shop', 'quick', 'cart', 'orders'] as const;
type Tab = (typeof TABS)[number];

/** Products of a quick order looked up at the same time. */
const AT_ONCE = 4;

/** A line of a quick order, and why it is not in the basket; nothing once it is. */
interface Tried {
  line: QuickLine;
  why: 'off_sale' | { text: string } | null;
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
        @case ('shop') { <xrm-product-list members [keyword]="keyword()" [held]="held" (add)="put($event)" /> }
        @case ('quick') {
          <form class="card field-stack" (submit)="$event.preventDefault(); quickOrder()">
            <div class="field">
              <label for="ps-quick">{{ 'shop.quick.label' | translate }}</label>
              <textarea id="ps-quick" dir="ltr" rows="8" spellcheck="false" data-testid="ps-quick" [readOnly]="busy()" [attr.aria-invalid]="!!quickFault()"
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
              @if (unread(); as text) { <base-message kind="error" [text]="text" (retry)="read()" /> } @else { <base-message kind="loading" [rows]="4" /> }
            } @else if (rows().length) {
              <xrm-basket-table data-testid="ps-cart" [rows]="rows()" [currency]="cart()!.currency" [total]="cart()!.total" [label]="'shop.totalBeforeVat' | translate"
                                [disabled]="busy()" (chosen)="change($event.id, $event.quantity)" />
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
  private readonly announcer = inject(Announcer);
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
  /** Why the basket could not be read. */
  protected readonly unread = signal<string | null>(null);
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

  /** What is done with the basket: one after the other, each from what the last one left. */
  private readonly steps = new Subject<Observable<unknown>>();

  constructor() {
    this.steps.pipe(concatMap(step => step), takeUntilDestroyed()).subscribe();
    effect(() => {
      this.keyword();
      untracked(() => {
        this.cart.set(null);
        this.closed.set(false);
        this.read();
      });
    });
  }

  /** Reads the basket; also the way to try again. */
  protected read(): void {
    this.unread.set(null);
    this.steps.next(this.basket().pipe(catchError((e: ApiError) => {
      if (e.status === 401 || e.status === 404) this.failed(e);
      else this.unread.set(this.lang.errorText(e));
      return EMPTY;
    })));
  }

  protected show(tab: Tab): void {
    this.notice.set(null);
    this.error.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'shop' ? null : tab }, queryParamsHandling: 'merge' });
  }

  put({ item, quantity }: Added): void {
    this.error.set(null);
    this.next(this.write(item.product_id, held => held + quantity).pipe(
      tap(() => this.announcer.announce(this.lang.translate('shop.added', { name: basketName(item, this.lang.isRtl()) }))),
    ));
  }

  change(product: string, quantity: number): void {
    this.error.set(null);
    this.next(this.write(product, () => quantity));
  }

  /** Does `work` once everything before it is done, and says what goes wrong with it. */
  private next(work: Observable<unknown>): void {
    this.steps.next(work.pipe(catchError((e: ApiError) => {
      this.failed(e);
      return EMPTY;
    })));
  }

  /** The basket; it is read first where that has not happened yet. */
  private basket(): Observable<Cart> {
    return defer(() => {
      const cart = this.cart();
      return cart ? of(cart) : this.store.cart(this.keyword()).pipe(tap(read => this.cart.set(read)));
    });
  }

  /** Changes how many of a product there are, from how many the basket holds when its turn comes. */
  private write(product: string, quantity: (held: number) => number): Observable<Cart> {
    return this.basket().pipe(
      concatMap(() => this.store.setLine(this.keyword(), product, quantity(this.held(product)))),
      tap(cart => this.cart.set(cart)),
    );
  }

  /** Puts a line of a quick order into the basket. One that is refused holds up no other. */
  private tryLine(line: QuickLine, item: CatalogueItem | undefined): Observable<Tried> {
    if (!item) return of({ line, why: 'off_sale' });
    return this.write(item.product_id, held => held + line.quantity).pipe(
      map((): Tried => ({ line, why: null })),
      catchError((e: ApiError) => e.status === 401 ? throwError(() => e) : of<Tried>({ line, why: { text: this.lang.errorText(e) } })),
    );
  }

  /** Puts every product whose code is on sale into the basket; the lines that did not get there stay, to be put right. */
  quickOrder(): void {
    this.notice.set(null);
    this.error.set(null);
    const { lines, bad } = parseQuickOrder(this.quickText());
    this.quickFault.set(bad === null ? null : this.lang.translate('shop.quick.badLine', { line: bad }));
    if (bad !== null || !lines.length || this.busy()) return;
    this.busy.set(true);
    this.next(from(lines).pipe(
      mergeMap((line, at) => this.store.catalogue(this.keyword(), line.sku).pipe(
        map(found => ({ at, line, item: found.find(item => item.sku?.toLowerCase() === line.sku.toLowerCase()) })),
      ), AT_ONCE),
      toArray(),
      concatMap(found => from(found.sort((a, b) => a.at - b.at))),
      concatMap(({ line, item }) => this.tryLine(line, item)),
      toArray(),
      tap(tried => this.tookQuickOrder(tried)),
    ));
  }

  private tookQuickOrder(tried: readonly Tried[]): void {
    this.busy.set(false);
    const left = tried.filter(({ why }) => why);
    const offSale = left.filter(({ why }) => why === 'off_sale').map(({ line }) => line.sku);
    const refused = left.flatMap(({ why }) => (why && why !== 'off_sale' ? [why.text] : []));
    this.quickText.set(left.map(({ line }) => `${line.sku} ${line.quantity}`).join('\n'));
    this.quickFault.set([
      ...(offSale.length ? [this.lang.translate('shop.quick.notFound', { codes: this.format.list(offSale) })] : []),
      ...new Set(refused),
    ].join(' ') || null);
    if (left.length < tried.length) this.notice.set('shop.quick.added');
  }

  /** Orders what is in the basket. A quantity typed just before is still on its way: it comes first, and when it goes wrong nothing is ordered. */
  checkout(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.next(defer(() => this.busy() ? this.store.checkout(this.keyword(), this.coupon().trim()) : EMPTY).pipe(tap(done => {
      this.busy.set(false);
      this.coupon.set('');
      this.cart.update(cart => cart && { ...cart, cart_id: null, lines: [], total: '0', can_check_out: false });
      this.show('orders');
      this.notice.set(done.needs_approval ? 'shop.waits' : 'shop.placed');
    })));
  }

  private failed(e: ApiError): void {
    this.busy.set(false);
    if (e.status === 401) {
      this.signedOut.emit();
      return;
    }
    if (e.status === 404 && !this.cart()) {
      this.closed.set(true);
      return;
    }
    this.error.set(this.lang.errorText(e));
    // What the basket holds shows again where somebody typed another number.
    this.cart.update(cart => cart && { ...cart });
  }
}
