import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, PagerComponent } from '@attome/base/ui';

import { AGEING_BUCKETS, AgeingRow, AgeingTotals, BillingService } from '../data/billing.service';

type Bucket = (typeof AGEING_BUCKETS)[number];

/** `day` (`YYYY-MM-DD`) moved back by `days`. Pure. */
function before(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The address filter of the invoice list that holds one amount of the
 * report: the account's unpaid invoices due in that bucket's days. Pure.
 */
export function invoicesBehind(asOf: string, account: string | null, bucket: Bucket | null): string {
  const due: Record<Bucket, { operator: string; value: string; valueTo?: string }> = {
    current: { operator: 'after', value: asOf },
    days_1_30: { operator: 'between', value: before(asOf, 30), valueTo: before(asOf, 1) },
    days_31_60: { operator: 'between', value: before(asOf, 60), valueTo: before(asOf, 31) },
    days_61_90: { operator: 'between', value: before(asOf, 90), valueTo: before(asOf, 61) },
    over_90: { operator: 'before', value: before(asOf, 91) },
  };
  return JSON.stringify([
    ...(account ? [{ field: 'account_ref', operator: 'eq', value: account }] : []),
    ...(bucket ? [{ field: 'due_date', ...due[bucket] }] : []),
    { field: 'open_total', operator: 'gt', value: 0 },
  ]);
}

/**
 * The receivables ageing (roadmap F4-T16): what each account owes, per
 * currency, in five groups by days past due, with everything owed per
 * currency above. An account leads to its statement, an amount to the
 * invoices behind it. Amounts keep their currency's decimals (three for KWD,
 * BHD, OMR and JOD).
 */
@Component({
  selector: 'xrm-ageing-report',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, PagerComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack" [attr.dir]="dir()">
      <base-page-header [heading]="'billingAgeing.title' | translate" [lead]="'billingAgeing.lead' | translate">
        <label class="inline-field"><span>{{ 'billingAgeing.asOf' | translate }}</span>
          <input type="date" data-testid="ageing-day" [value]="asOf()" (change)="setAsOf($event)" />
        </label>
      </base-page-header>

      @if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else if (rows() === null) {
        <base-message kind="loading" [rows]="6" />
      } @else if (!rows()!.length) {
        <base-message kind="empty" icon="las la-check-circle" [heading]="'billingAgeing.empty' | translate" [text]="'billingAgeing.emptyText' | translate" />
      } @else {
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th scope="col">{{ 'billingAgeing.account' | translate }}</th>
                @for (bucket of buckets; track bucket) { <th scope="col" class="num">{{ 'billingAgeing.bucket.' + bucket | translate }}</th> }
                <th scope="col" class="num">{{ 'billingAgeing.total' | translate }}</th>
              </tr>
            </thead>
            <tbody>
              @for (total of totals(); track total.currency) {
                <tr class="agr-totals" [attr.data-totals]="total.currency">
                  <th scope="row">{{ 'billingAgeing.allAccounts' | translate }}</th>
                  @for (bucket of buckets; track bucket) { <td class="num">{{ shown(total[bucket], total.currency) }}</td> }
                  <td class="num">{{ shown(total.total, total.currency) }}</td>
                </tr>
              }
              @for (row of rows(); track row.account_id + row.currency) {
                <tr [attr.data-account]="row.account_id">
                  <th scope="row">
                    <a class="cell-link" [routerLink]="['/xrm/billing/accounts', row.account_id, 'statement']" dir="auto">{{ row.account_name || ('names.unnamed' | translate) }}</a>
                  </th>
                  @for (bucket of buckets; track bucket) {
                    <td class="num">
                      @if (owed(row[bucket])) {
                        <a class="agr-amount" routerLink="/xrm/entity/invoice/list" [queryParams]="{ filters: behind(row.account_id, bucket) }">{{ shown(row[bucket], row.currency) }}</a>
                      } @else { — }
                    </td>
                  }
                  <td class="num">
                    <a class="agr-amount" routerLink="/xrm/entity/invoice/list" [queryParams]="{ filters: behind(row.account_id, null) }"><strong>{{ shown(row.total, row.currency) }}</strong></a>
                  </td>
                </tr>
              }
            </tbody>
          </table>
          @if (total() > pageSize) { <base-pager [page]="page()" [pageSize]="pageSize" [total]="total()" (pageChange)="go($event)" /> }
        </div>
      }
    </section>
  `,
  styles: [`
    .agr-totals > * { background: var(--color-surface-muted); font-weight: 600; }
    .agr-amount { color: inherit; text-decoration: none; }
    .agr-amount:hover { color: var(--color-accent-hover); text-decoration: underline; }
  `],
})
export class AgeingReportComponent implements OnInit {
  private readonly billing = inject(BillingService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly buckets = AGEING_BUCKETS;
  readonly asOf = signal(new Date().toISOString().slice(0, 10));
  readonly page = signal(1);
  readonly pageSize = 50;
  readonly total = signal(0);
  /** Null while they are read. */
  readonly rows = signal<AgeingRow[] | null>(null);
  readonly totals = signal<AgeingTotals[]>([]);
  readonly error = signal<string | null>(null);

  readonly dir = computed(() => (this.lang.isRtl() ? 'rtl' : 'ltr'));

  ngOnInit(): void {
    this.load();
  }

  owed(amount: string): boolean { return Number(amount) !== 0; }

  /** An amount with its currency; a dash where nothing is owed. */
  shown(amount: string, currency: string): string {
    return this.owed(amount) ? this.format.money(amount, currency, true) : '—';
  }

  behind(account: string, bucket: Bucket | null): string {
    return invoicesBehind(this.asOf(), account, bucket);
  }

  setAsOf(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    if (!value) return;
    this.asOf.set(value);
    this.page.set(1);
    this.load();
  }

  go(page: number): void {
    this.page.set(page);
    this.load();
  }

  load(): void {
    this.error.set(null);
    this.billing.ageing(this.asOf(), this.page(), this.pageSize).subscribe({
      next: result => {
        this.rows.set(result.items);
        this.total.set(result.total);
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
    this.billing.ageingTotals(this.asOf()).subscribe({
      next: result => this.totals.set(result.items),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
