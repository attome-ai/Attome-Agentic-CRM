import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, OnInit, booleanAttribute, computed, inject, input, signal, viewChild,
} from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

/** `GET /api/v1/pay/{token}`: what the payer is asked to pay, or what they paid. */
export interface PayView {
  /** `paid` for a month after the payment. */
  status: 'open' | 'paid';
  amount: string;
  currency: string;
  invoice_number: string | null;
  seller_name: string | null;
  locale: string;
  expires_at: string;
}

/** A gateway's embeddable payment form (HyperPay). */
export interface CheckoutWidget {
  script_url: string;
  integrity: string | null;
  brands: string;
}

/** `POST /api/v1/pay/{token}/checkout`. */
export interface CheckoutStarted {
  payment_id: string;
  redirect_url: string | null;
  widget: CheckoutWidget | null;
}

/** Back from the gateway, the page asks this often whether the payment arrived. */
const ASK_EVERY = 3000;
const ASK_TIMES = 20;

/**
 * The hosted payment page (roadmap F5-T15) at `/pay/:token`: public, no
 * session. It shows only what the link's public endpoint returns (amount,
 * invoice number, seller) and, on Pay, starts the gateway's checkout: the
 * payer is sent to the gateway's own page, or the gateway's form is
 * embedded here (HyperPay). Card details are only ever typed on the
 * gateway's page or form, never into an Attome field.
 *
 * The gateway sends the payer back to `/pay/:token/return`. What it adds to
 * that address proves nothing, so the page asks the server, which knows from
 * the gateway itself, and says "paid" only when the server does. Until then
 * it does not simply ask for the money again.
 */
@Component({
  selector: 'app-pay-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, TranslatePipe],
  template: `
    <base-public-page [name]="view()?.seller_name">
      @if (over()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'pay.missingTitle' | translate" [text]="'pay.notFound' | translate" data-testid="pay-missing" />
      } @else if (view(); as shown) {
        @if (shown.status === 'paid') {
          <base-message kind="empty" icon="las la-check-circle" [heading]="'pay.paid' | translate" [text]="paidText()" data-testid="pay-paid" />
        } @else if (waiting()) {
          <h1 class="page-title">{{ 'pay.waiting' | translate }}</h1>
          <p class="page-lead" role="status" data-testid="pay-waiting"><i class="las la-circle-notch spin" aria-hidden="true"></i> {{ 'pay.waitingText' | translate }}</p>
        } @else {
          <h1 class="page-title">{{ shown.invoice_number ? ('pay.invoiceTitle' | translate: { number: shown.invoice_number }) : ('pay.title' | translate) }}</h1>
          @if (shown.seller_name) { <p class="page-lead">{{ 'pay.toSeller' | translate: { seller: shown.seller_name } }}</p> }
          <p class="amount" data-testid="pay-amount">{{ amount() }}</p>
          @if (unheard()) {
            <p class="notice" data-tone="warning" role="alert" data-testid="pay-unheard"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'pay.unheard' | translate }}</p>
            <div class="public-form">
              <button type="button" class="btn-primary" data-testid="pay-check" (click)="ask(1)">{{ 'pay.check' | translate }}</button>
              <button type="button" class="btn" data-testid="pay-again" (click)="unheard.set(false)">{{ 'pay.again' | translate }}</button>
            </div>
          } @else if (!embedded()) {
            @if (failed()) {
              <p class="notice" data-tone="danger" role="alert" data-testid="pay-failed"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'pay.failed' | translate }}</p>
            }
            <div class="public-form">
              <button type="button" class="btn-primary" data-testid="pay-button" [disabled]="starting()" (click)="pay()">
                {{ starting() ? ('pay.starting' | translate) : ('pay.payAmount' | translate: { amount: amount() }) }}
              </button>
            </div>
            <p class="public-note"><i class="las la-lock" aria-hidden="true"></i> {{ 'pay.secure' | translate }}</p>
          }
        }
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="ask(0)" />
      } @else {
        <base-message kind="loading" [heading]="'pay.loading' | translate" [rows]="3" />
      }
      <div #widgetHost></div>
    </base-public-page>
  `,
  styles: `
    .amount { margin-block-start: 1.25rem; font-size: 1.75rem; line-height: 2.25rem; font-weight: 700; font-variant-numeric: tabular-nums; }
    .notice { margin-block-start: 1rem; }
  `,
})
export class PayPageComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly doc = inject(DOCUMENT);
  private readonly format = inject(LocalFormat);

  /** The link's `{public_id}.{secret}`, from the route. */
  readonly token = input.required<string>();
  /** The payer comes back from the gateway. */
  readonly returned = input(false, { transform: booleanAttribute });

  readonly view = signal<PayView | null>(null);
  /** The link is unknown, wrong, expired or cancelled; the page never says which. */
  readonly over = signal(false);
  readonly error = signal<string | null>(null);
  readonly starting = signal(false);
  readonly failed = signal(false);
  readonly embedded = signal(false);
  /** Asking the server whether the payment arrived. */
  readonly waiting = signal(false);
  /** Nothing was heard of the payment: it may still arrive. */
  readonly unheard = signal(false);

  readonly amount = computed(() => {
    const view = this.view();
    return view ? this.format.money(view.amount, view.currency, true) : '';
  });
  protected readonly paidText = computed(() => {
    const number = this.view()?.invoice_number;
    return this.lang.translate(number ? 'pay.paidInvoice' : 'pay.paidText', { amount: this.amount(), number: number ?? '' });
  });

  private readonly widgetHost = viewChild<ElementRef<HTMLElement>>('widgetHost');
  private next: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.next));
  }

  ngOnInit(): void {
    this.ask(this.returned() ? ASK_TIMES : 0);
  }

  private path(): string {
    return `/api/v1/pay/${encodeURIComponent(this.token())}`;
  }

  /** Reads the link; `times` more when the payment it should show has not arrived. */
  ask(times: number): void {
    this.error.set(null);
    this.waiting.set(times > 0);
    this.sdk.get<PayView>(this.path()).subscribe({
      next: view => {
        this.view.set(view);
        if (view.status === 'paid' || !this.returned()) this.waiting.set(false);
        else this.askAgain(times);
      },
      error: (e: ApiError) => {
        if (e.status === 404) this.over.set(true);
        else if (times > 0 && this.view()) this.askAgain(times);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  private askAgain(times: number): void {
    if (times > 1) {
      this.next = setTimeout(() => this.ask(times - 1), ASK_EVERY);
      return;
    }
    this.waiting.set(false);
    this.unheard.set(true);
  }

  pay(): void {
    this.starting.set(true);
    this.failed.set(false);
    this.sdk.post<CheckoutStarted>(`${this.path()}/checkout`, { body: {} }).subscribe({
      next: started => {
        // The button stays off while the browser leaves for the gateway.
        if (started.redirect_url) this.doc.location.assign(started.redirect_url);
        else if (started.widget) this.mountWidget(started.widget);
        else this.refused();
      },
      error: (e: ApiError) => {
        this.refused();
        // Somebody else may have paid it meanwhile.
        if (e.status === 404) this.ask(0);
      },
    });
  }

  private refused(): void {
    this.starting.set(false);
    this.failed.set(true);
  }

  /** The gateway's form and script, the card fields being the gateway's. */
  private mountWidget(widget: CheckoutWidget): void {
    const host = this.widgetHost()?.nativeElement;
    if (!host || !widget.script_url.startsWith('https://')) {
      this.refused();
      return;
    }
    const form = this.doc.createElement('form');
    form.action = `${this.doc.location.origin}/pay/${encodeURIComponent(this.token())}/return`;
    form.className = 'paymentWidgets';
    form.setAttribute('data-brands', widget.brands);
    const script = this.doc.createElement('script');
    script.src = widget.script_url;
    if (widget.integrity) {
      script.integrity = widget.integrity;
      script.crossOrigin = 'anonymous';
    }
    host.replaceChildren(form, script);
    this.embedded.set(true);
  }
}
