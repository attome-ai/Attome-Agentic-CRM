import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked,
} from '@angular/core';
import { type ApiError, TranslatePipe, asciiDigits, countryChoices, plainCode } from '@attome/base';
import { ComboComponent, MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { OrderSumComponent } from '../order-sum.component';
import { PlacedOrderComponent } from '../placed-order.component';
import type { ShippingOption } from '../store.service';
import { type BasketLine, basketTotal } from './store-basket';
import { StoreBlockDirective } from './store-block.directive';

/** What a guest writes before the order can be placed. */
export interface CheckoutEntries {
  code: string;
  name: string;
  address: string;
  country: string | null;
  rate: string | null;
}

/** A six-digit code, spaces ignored. Pure. */
export function validCode(code: string): boolean {
  return /^\d{6}$/.test(plainCode(code));
}

/** What a guest's checkout still lacks, each with the text that says so. Pure. */
export function checkoutMissing(entered: CheckoutEntries): Partial<Record<keyof CheckoutEntries, string>> {
  return {
    ...(!validCode(entered.code) && { code: 'shop.checkout.needCode' }),
    ...(!entered.name.trim() && { name: 'shop.checkout.needName' }),
    ...(!entered.address.trim() && { address: 'shop.checkout.needAddress' }),
    ...(!entered.country && { country: 'shop.checkout.needCountry' }),
    ...(!entered.rate && { rate: 'shop.checkout.needDelivery' }),
  };
}

/** What a code was sent for: another basket needs another code. */
function contentsOf(lines: readonly BasketLine[]): string {
  return lines.map(line => `${line.product_id} ${line.quantity}`).join('\n');
}

/**
 * F8-T10 — `store.checkout`: a guest's checkout over F8-T7. The phone gets a
 * code for what is in the basket; with the code, the name and address, a way
 * to have it delivered (F8-T7's shipping options) and cash on delivery or
 * paying online, the order is placed once (one key per checkout, so a retry
 * returns the same order). The server prices everything again: the sum shown
 * before is its own for each way of delivery, and offers only take from it.
 */
@Component({
  selector: 'xrm-store-checkout',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, MessageComponent, OrderSumComponent, PlacedOrderComponent, TranslatePipe],
  host: { 'data-testid': 'store-checkout' },
  template: `
    @if (order(); as placed) {
      <xrm-placed-order [order]="placed" />
    } @else if (!basket.lines().length) {
      <div class="card"><base-message kind="empty" icon="las la-shopping-cart" [heading]="'shop.emptyBasket' | translate" [text]="'shop.emptyBasketText' | translate" /></div>
    } @else if (!checkout()) {
      <form class="card field-stack" (submit)="$event.preventDefault(); start()">
        <div class="field">
          <label for="sb-phone">{{ 'shop.checkout.phone' | translate }}</label>
          <input id="sb-phone" type="tel" dir="ltr" autocomplete="tel" required [value]="phone()" (input)="phone.set($any($event.target).value)" />
          <span class="hint">{{ 'shop.checkout.phoneHint' | translate }}</span>
        </div>
        @if (changed()) { <p class="notice" role="status"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'shop.checkout.changed' | translate }}</p> }
        @if (error(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <div><button type="submit" class="btn-primary" [disabled]="busy()" data-send-code>{{ (busy() ? 'shop.checkout.sending' : 'shop.checkout.sendCode') | translate }}</button></div>
      </form>
    } @else {
      <form class="card field-stack" novalidate (submit)="$event.preventDefault(); place()">
        <div class="field">
          <label for="sb-code">{{ 'shop.checkout.code' | translate }}</label>
          <input id="sb-code" inputmode="numeric" autocomplete="one-time-code" dir="ltr" required [attr.aria-invalid]="!!faults().code" aria-describedby="sb-code-note"
                 [value]="code()" (input)="code.set($any($event.target).value)" />
          <span class="hint" id="sb-code-note">{{ 'shop.checkout.codeSent' | translate: { phone: sentTo() } }}
            <button type="button" class="btn-link" data-new-code (click)="askAgain()">{{ 'shop.checkout.again' | translate }}</button></span>
          @if (faults().code; as text) { <span class="field-error" data-missing="code">{{ text | translate }}</span> }
        </div>
        <div class="field">
          <label for="sb-name">{{ 'shop.checkout.name' | translate }}</label>
          <input id="sb-name" dir="auto" autocomplete="name" required [attr.aria-invalid]="!!faults().name" [value]="fullName()" (input)="fullName.set($any($event.target).value)" />
          @if (faults().name; as text) { <span class="field-error" data-missing="name">{{ text | translate }}</span> }
        </div>
        <div class="field">
          <label for="sb-address">{{ 'shop.checkout.address' | translate }}</label>
          <textarea id="sb-address" rows="2" dir="auto" autocomplete="street-address" required [attr.aria-invalid]="!!faults().address"
                    [value]="address()" (input)="address.set($any($event.target).value)"></textarea>
          @if (faults().address; as text) { <span class="field-error" data-missing="address">{{ text | translate }}</span> }
        </div>
        <div class="form-row-2">
          <div class="field">
            <label for="sb-city">{{ 'shop.checkout.city' | translate }}</label>
            <input id="sb-city" dir="auto" autocomplete="address-level2" [value]="city()" (change)="city.set($any($event.target).value)" />
          </div>
          <div class="field">
            <label for="sb-country">{{ 'shop.checkout.country' | translate }}</label>
            <base-combo required inputId="sb-country" [options]="countries()" [(value)]="country" />
            @if (faults().country; as text) { <span class="field-error" data-missing="country">{{ text | translate }}</span> }
          </div>
        </div>
        <div class="field">
          <span id="sb-delivery">{{ 'shop.checkout.delivery' | translate }}</span>
          @if (options.error(); as text) {
            <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
          } @else if (options.value()?.length) {
            <div class="choice-cards" role="radiogroup" aria-labelledby="sb-delivery">
              @for (option of options.value(); track option.rate_id) {
                <label>
                  <input type="radio" name="sb-rate" [checked]="rate()?.rate_id === option.rate_id" (change)="wanted.set(option.rate_id)" />
                  <span dir="auto">{{ option.zone }}</span><span class="hint">{{ priceOf(option) }}</span>
                </label>
              }
            </div>
          } @else if (options.value()) {
            <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'shop.checkout.noDelivery' | translate }}</p>
          }
          @if (faults().rate && !options.value()) { <span class="field-error" data-missing="rate">{{ faults().rate! | translate }}</span> }
        </div>
        <div class="field">
          <span id="sb-payment">{{ 'shop.checkout.payment' | translate }}</span>
          <div class="choice-cards" role="radiogroup" aria-labelledby="sb-payment">
            <label>
              <input type="radio" name="sb-pay" [checked]="!cash()" (change)="cash.set(false)" />
              <span>{{ 'shop.checkout.online' | translate }}</span><span class="hint">{{ 'shop.checkout.onlineHint' | translate }}</span>
            </label>
            <label>
              <input type="radio" name="sb-pay" [checked]="cash()" (change)="cash.set(true)" data-cash />
              <span>{{ 'shop.checkout.cash' | translate }}</span>
              <span class="hint">{{ 'shop.checkout.cashHint' | translate }}@if (fee(); as costs) { {{ 'shop.checkout.cashFee' | translate: { fee: costs } }}}</span>
            </label>
          </div>
        </div>
        <div class="field">
          <label for="sb-coupon">{{ 'shop.coupon' | translate }}</label>
          <input id="sb-coupon" dir="ltr" autocomplete="off" [value]="coupon()" (input)="coupon.set($any($event.target).value)" />
          <span class="hint">{{ 'shop.couponHint' | translate }}</span>
        </div>
        @if (sum(); as adds) { <xrm-order-sum [sum]="adds" [currency]="basket.currency()" /> }
        @if (error(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <div><button type="submit" class="btn-primary" [disabled]="busy()" data-place>{{ (busy() ? 'shop.placing' : 'shop.place') | translate }}</button></div>
      </form>
    }
  `,
  styles: `form { max-inline-size: 44rem; }`,
})
export class StoreCheckoutComponent extends StoreBlockDirective {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly phone = signal('');
  readonly code = signal('');
  readonly fullName = signal('');
  readonly address = signal('');
  readonly city = signal('');
  readonly country = signal<string | null>('SA');
  readonly wanted = signal<string | null>(null);
  readonly cash = signal(false);
  readonly coupon = signal('');
  readonly busy = signal(false);
  protected readonly turn = signal(0);

  /** The checkout a code was sent for, and what was in the basket then. */
  protected readonly checkout = signal<string | null>(null);
  private contents = '';
  /** The basket is not the one the code was sent for any more. */
  protected readonly changed = signal(false);
  /** The order placed here just now, until the basket is filled again. */
  readonly order = computed(() => this.done() && !this.basket.lines().length ? this.basket.lastOrder() : null);
  private readonly done = signal(false);
  /** The number as it was typed, in one piece also between Arabic words. */
  protected readonly sentTo = computed(() => `\u2066${this.phone()}\u2069`);
  private readonly pressed = signal(false);

  protected readonly countries = computed(() => countryChoices(this.lang.intlLocale()));
  private readonly products = computed(() => basketTotal(this.basket.lines(), 'net'));

  /** The ways to have it delivered to the address, asked once a code was sent. */
  protected readonly options = answerTo(
    () => {
      this.turn();
      const [keyword, country] = [this.keyword(), this.country()];
      return keyword && country && this.checkout() ? { keyword, country, city: this.city().trim(), products: this.products() } : null;
    },
    ({ keyword, country, city, products }) => this.store.shipping(keyword, country, city, products),
  );
  /** The chosen one, the cheapest until somebody chooses. */
  readonly rate = computed(() => {
    const options = this.options.value() ?? [];
    return options.find(option => option.rate_id === this.wanted()) ?? options.at(0) ?? null;
  });
  protected readonly sum = computed(() => {
    const rate = this.rate();
    return rate && { subtotal: this.products(), ...(this.cash() ? rate.paid_on_delivery : rate.paid_online) };
  });
  /** What paying on delivery costs more, in words. */
  protected readonly fee = computed(() => {
    const fee = this.rate()?.cod_fee;
    return Number(fee) > 0 ? this.format.money(fee, this.basket.currency()) : null;
  });

  readonly missing = computed(() => checkoutMissing({
    code: this.code(), name: this.fullName(), address: this.address(), country: this.country(), rate: this.rate()?.rate_id ?? null,
  }));
  /** What is missing, said once somebody tried to place the order. */
  protected readonly faults = computed((): Partial<Record<keyof CheckoutEntries, string>> => this.pressed() ? this.missing() : {});

  constructor() {
    super();
    effect(() => {
      const contents = contentsOf(this.basket.lines());
      untracked(() => {
        if (!this.checkout() || contents === this.contents) return;
        this.askAgain();
        this.changed.set(true);
      });
    });
  }

  protected priceOf({ amount }: ShippingOption): string {
    return Number(amount) > 0
      ? this.lang.translate('shop.checkout.beforeVat', { amount: this.format.money(amount, this.basket.currency()) })
      : this.lang.translate('shop.checkout.free');
  }

  start(): void {
    const keyword = this.keyword();
    if (!keyword || this.busy()) return;
    const lines = this.basket.lines();
    this.busy.set(true);
    this.error.set(null);
    this.store.guestStart(keyword, asciiDigits(this.phone()).trim(), lines.map(line => ({ product_id: line.product_id, quantity: String(line.quantity) }))).subscribe({
      next: started => {
        this.busy.set(false);
        this.changed.set(false);
        this.contents = contentsOf(lines);
        this.checkout.set(started.checkout_id);
        this.focus('#sb-code');
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  /** Back to the number, for another code. */
  protected askAgain(): void {
    this.checkout.set(null);
    this.code.set('');
    this.error.set(null);
    this.pressed.set(false);
  }

  place(): void {
    const [keyword, checkout, rate, country] = [this.keyword(), this.checkout(), this.rate(), this.country()];
    if (!keyword || !checkout || this.busy()) return;
    this.pressed.set(true);
    this.error.set(null);
    if (Object.keys(this.missing()).length || !rate || !country) {
      this.focus('[aria-invalid="true"], .field:has(.field-error) input');
      return;
    }
    this.busy.set(true);
    this.store.guestConfirm(keyword, {
      checkout_id: checkout,
      code: plainCode(this.code()),
      name: this.fullName().trim(),
      address: this.address().trim(),
      country,
      city: this.city().trim() || null,
      shipping_rate_id: rate.rate_id,
      cash_on_delivery: this.cash(),
      coupon: this.coupon().trim() || null,
    }, `guest-${checkout}`).subscribe({
      next: order => {
        this.busy.set(false);
        this.askAgain();
        this.done.set(true);
        this.basket.placed(order, this.cash());
      },
      error: (e: ApiError) => this.failed(e, e.status === 401 ? 'shop.checkout.wrongCode' : null),
    });
  }

  private failed(e: ApiError, words: string | null = null): void {
    this.busy.set(false);
    this.error.set(words ? this.lang.translate(words) : this.lang.errorText(e));
  }

  /** Puts the cursor where something is to be written next. */
  private focus(where: string): void {
    afterNextRender(() => this.element.nativeElement.querySelector<HTMLElement>(where)?.focus(), { injector: this.injector });
  }
}
