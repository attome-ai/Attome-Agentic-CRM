import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PublicPageComponent, StatusComponent } from '@attome/base/ui';

/** `GET /api/v1/quote-acceptance/{token}`; every amount is decimal text. */
export interface QuoteView {
  quote_number: string | null;
  name: string | null;
  currency: string | null;
  valid_from: string | null;
  expires_on: string | null;
  payment_terms: string | null;
  terms: string | null;
  subtotal: string | null;
  discount_total: string | null;
  vat_estimate: string | null;
  grand_total: string | null;
  status: 'sent' | 'accepted' | 'rejected' | 'expired';
  /** Who decided, for a refusal too. */
  accepted_by_name: string | null;
  decided_at: string | null;
  lines: {
    product: string | null; product_ar: string | null; quantity: string | null; unit_price: string | null;
    discount_amount: string | null; tax_amount: string | null; line_total: string | null;
  }[];
}

/**
 * D9-T3: the public quote page at `/quote/:token`, from the link the
 * salesperson sends. No session: it shows the quote (lines, totals, terms)
 * and lets the customer accept or decline it with their name. An altered,
 * expired or superseded link shows a message and no quote.
 */
@Component({
  selector: 'xrm-quote-accept',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, StatusComponent, TranslatePipe],
  template: `
    <base-public-page size="wide">
      @if (over()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'quoteAccept.over' | translate" [text]="'quoteAccept.overText' | translate" data-testid="qa-missing" />
      } @else if (quote(); as shown) {
        <header class="head">
          <h1 class="page-title" dir="auto">{{ shown.name || ('quoteAccept.title' | translate) }}</h1>
          @if (shown.status !== 'sent') { <base-status [state]="shown.status" /> }
        </header>
        <p class="page-lead">
          @if (shown.quote_number) { <bdi>{{ shown.quote_number }}</bdi> }
          @if (shown.quote_number && until()) { · }
          @if (until(); as day) { {{ 'quoteAccept.until' | translate: { day } }} }
        </p>
        @if (shown.status !== 'sent') {
          <p class="notice" role="status" data-testid="qa-decided" [attr.data-tone]="shown.status === 'accepted' ? 'good' : 'info'">
            <i class="las {{ shown.status === 'accepted' ? 'la-check-circle' : 'la-info-circle' }}" aria-hidden="true"></i>{{ decided() }}
          </p>
        }
        <div class="table-wrap">
          <table class="cards-on-phone" data-testid="qa-lines">
            <thead><tr>
              <th scope="col">{{ 'quoteAccept.item' | translate }}</th>
              <th scope="col" class="num">{{ 'quoteAccept.quantity' | translate }}</th>
              <th scope="col" class="num">{{ 'quoteAccept.unitPrice' | translate }}</th>
              @if (hasDiscounts()) { <th scope="col" class="num">{{ 'quoteAccept.discount' | translate }}</th> }
              <th scope="col" class="num">{{ 'quoteAccept.lineTotal' | translate }}</th>
            </tr></thead>
            <tbody>
              @for (line of shown.lines; track $index) {
                <tr>
                  <td dir="auto">{{ product(line) || ('quoteAccept.unnamed' | translate) }}</td>
                  <td class="num" [attr.data-label]="'quoteAccept.quantity' | translate">{{ format.number(+(line.quantity ?? 1)) }}</td>
                  <td class="num" [attr.data-label]="'quoteAccept.unitPrice' | translate">{{ format.price(line.unit_price, shown.currency, true) }}</td>
                  @if (hasDiscounts()) { <td class="num" [attr.data-label]="'quoteAccept.discount' | translate">{{ isSome(line.discount_amount) ? money(line.discount_amount) : '' }}</td> }
                  <td class="num" [attr.data-label]="'quoteAccept.lineTotal' | translate">{{ money(line.line_total) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <dl class="sums" data-testid="qa-sums">
          @if (shown.subtotal) { <dt>{{ 'quoteAccept.subtotal' | translate }}</dt><dd>{{ money(shown.subtotal) }}</dd> }
          @if (isSome(shown.discount_total)) { <dt>{{ 'quoteAccept.discount' | translate }}</dt><dd>&minus;{{ money(shown.discount_total) }}</dd> }
          @if (shown.vat_estimate) { <dt>{{ 'quoteAccept.vat' | translate }}</dt><dd>{{ money(shown.vat_estimate) }}</dd> }
          <dt>{{ 'quoteAccept.total' | translate }}</dt><dd data-testid="qa-total">{{ money(shown.grand_total) }}</dd>
        </dl>
        @if (shown.payment_terms || shown.terms) {
          <section class="terms">
            <h2>{{ 'quoteAccept.terms' | translate }}</h2>
            @if (shown.payment_terms) { <p dir="auto">{{ shown.payment_terms }}</p> }
            @if (shown.terms) { <p dir="auto">{{ shown.terms }}</p> }
          </section>
        }
        @if (shown.status === 'sent') {
          <form class="public-form" data-testid="qa-form" (submit)="$event.preventDefault(); decide('accept')">
            <h2>{{ 'quoteAccept.decide' | translate }}</h2>
            <label class="field"><span>{{ 'quoteAccept.yourName' | translate }}</span>
              <input required maxlength="200" autocomplete="name" data-testid="qa-name" [value]="name()" (input)="name.set($any($event.target).value)" />
            </label>
            <label class="field"><span>{{ 'quoteAccept.note' | translate }}</span>
              <textarea rows="2" maxlength="2000" data-testid="qa-note" [value]="note()" (input)="note.set($any($event.target).value)"></textarea>
            </label>
            @if (error(); as message) {
              <p class="notice" data-tone="danger" role="alert" data-testid="qa-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
            }
            <div class="btn-row">
              <button type="submit" class="btn-primary" data-testid="qa-accept" [disabled]="busy() || !name().trim()">{{ 'quoteAccept.accept' | translate }}</button>
              <button type="button" class="btn" data-testid="qa-reject" [disabled]="busy() || !name().trim()" (click)="decide('reject')">{{ 'quoteAccept.reject' | translate }}</button>
            </div>
          </form>
        }
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else {
        <base-message kind="loading" />
      }
    </base-public-page>
  `,
  styles: `
    .head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; }
    .notice { margin-block-start: 1rem; }
    .table-wrap { margin-block: 1.5rem 1rem; }
    .sums { margin-inline-start: auto; }
    .terms { margin-block-start: 1.5rem; }
    .terms p { margin: .5rem 0 0; white-space: pre-line; overflow-wrap: anywhere; }
    .public-form { max-inline-size: 30rem; margin-block-start: 1.5rem; padding-block-start: 1.5rem; border-block-start: 1px solid var(--color-line); }
    .public-form h2, .public-form .btn-row { margin: 0; }
  `,
})
export class QuoteAcceptComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  /** The guest link's token, from the route. */
  readonly token = input.required<string>();

  readonly quote = signal<QuoteView | null>(null);
  /** The link is altered or expired, or the quote has a newer version. */
  readonly over = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly name = signal('');
  readonly note = signal('');

  /** The last day it can be accepted, while it can. */
  protected readonly until = computed(() => {
    const quote = this.quote();
    return quote?.status === 'sent' && quote.expires_on ? this.format.day(quote.expires_on) : '';
  });
  protected readonly hasDiscounts = computed(() => !!this.quote()?.lines.some(line => this.isSome(line.discount_amount)));
  /** What was decided, by whom and when. */
  protected readonly decided = computed(() => {
    const quote = this.quote();
    if (!quote || quote.status === 'sent') return '';
    const [name, day] = [quote.accepted_by_name, quote.decided_at ? this.format.day(quote.decided_at) : ''];
    return this.lang.translate(`quoteAccept.${quote.status}${name && day && quote.status !== 'expired' ? 'By' : ''}`, { name, day });
  });

  ngOnInit(): void {
    this.load();
  }

  private path(): string {
    return `/api/v1/quote-acceptance/${encodeURIComponent(this.token())}`;
  }

  load(): void {
    this.error.set(null);
    this.sdk.get<QuoteView>(this.path()).subscribe({
      next: quote => this.quote.set(quote),
      error: (e: ApiError) => this.refused(e),
    });
  }

  protected money(amount: string | null): string {
    return this.format.money(amount, this.quote()?.currency, true);
  }

  protected isSome(amount: string | null): boolean {
    return Number(amount ?? 0) > 0;
  }

  protected product(line: QuoteView['lines'][number]): string | null {
    return (this.lang.isRtl() && line.product_ar) || line.product;
  }

  decide(decision: 'accept' | 'reject'): void {
    if (!this.name().trim() || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<QuoteView>(this.path(), { body: { decision, name: this.name().trim(), note: this.note().trim() || null } }).subscribe({
      next: quote => {
        this.busy.set(false);
        this.quote.set(quote);
        // The decision stands at the top of the page.
        window.scrollTo({ top: 0 });
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.refused(e);
        if (e.status === 409) this.load();
      },
    });
  }

  private refused(e: ApiError): void {
    if (e.status === 404) this.over.set(true);
    else if (e.status !== 409) this.error.set(this.lang.errorText(e));
  }
}
