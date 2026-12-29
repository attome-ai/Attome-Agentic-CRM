import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, DayPipe, formatHijri, LangService, LocalFormat, toHijri, TranslatePipe, UserPreferencesService } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { AccountStatement, BillingService } from '../data/billing.service';

/** The first day of `iso`'s month. */
export function monthStart(iso: string): string {
  return `${iso.slice(0, 8)}01`;
}

/** Today in UTC, as `YYYY-MM-DD`. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * An account's statement (roadmap F4-T16): the opening balance, every
 * issued document, payment and write-off in the period, and the closing
 * balance, one table per currency. The period defaults to this month; when
 * the viewer reads dates in the Hijri calendar the chosen days are shown in
 * it too. A document leads to its invoice. Printing leaves out the shell and
 * the controls.
 */
@Component({
  selector: 'xrm-account-statement',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack" [attr.dir]="dir()">
      <base-page-header [heading]="'billingStatement.title' | translate" [lead]="'billingStatement.lead' | translate" [crumb]="name()" [crumbLink]="back()">
        <button type="button" class="btn ast-screen" (click)="print()"><i class="las la-file-pdf" aria-hidden="true"></i>{{ 'billingStatement.print' | translate }}</button>
      </base-page-header>
      <form class="filter-bar ast-screen" (submit)="$event.preventDefault(); load()">
        <label class="inline-field"><span>{{ 'billingStatement.from' | translate }}</span>
          <input type="date" [value]="from()" (change)="from.set(value($event))" required />
        </label>
        <label class="inline-field"><span>{{ 'billingStatement.to' | translate }}</span>
          <input type="date" [value]="to()" (change)="to.set(value($event))" required />
        </label>
        <button type="submit" class="btn">{{ 'billingStatement.show' | translate }}</button>
        @if (hijriPeriod(); as period) { <span class="muted">{{ period }}</span> }
      </form>
      @if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else if (statement(); as shown) {
        @for (section of shown.currencies; track section.currency) {
          <div class="table-wrap">
            <table class="data-table" [attr.data-currency]="section.currency" [attr.aria-label]="('billingStatement.title' | translate) + ' ' + section.currency">
              <thead>
                <tr>
                  <th scope="col">{{ 'billingStatement.date' | translate }}</th>
                  <th scope="col">{{ 'billingStatement.document' | translate }}</th>
                  <th scope="col">{{ 'billingStatement.reference' | translate }}</th>
                  <th scope="col" class="num">{{ 'billingStatement.amount' | translate }}</th>
                </tr>
              </thead>
              <tbody>
                <tr class="ast-sum">
                  <td colspan="3">{{ 'billingStatement.opening' | translate }}</td>
                  <td class="num">{{ format.money(section.opening_balance, section.currency, true) }}</td>
                </tr>
                @for (entry of section.entries; track $index) {
                  <tr>
                    <td class="nowrap">{{ entry.date | day }}</td>
                    <td>{{ 'billingStatement.kind.' + entry.kind | translate }}</td>
                    <td>
                      @if (entry.invoice_id) {
                        <a class="cell-link" routerLink="/xrm/entity/invoice/form" [queryParams]="{ id: entry.invoice_id }" dir="auto">{{ entry.reference || ('names.unnamed' | translate) }}</a>
                      } @else { <span dir="auto">{{ entry.reference || '—' }}</span> }
                    </td>
                    <td class="num">{{ format.money(entry.amount, section.currency, true) }}</td>
                  </tr>
                }
              </tbody>
              <tfoot>
                <tr class="ast-sum">
                  <th scope="row" colspan="3">{{ 'billingStatement.closing' | translate }}</th>
                  <td class="num">{{ format.money(section.closing_balance, section.currency, true) }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        } @empty {
          <base-message kind="empty" [heading]="'billingStatement.empty' | translate" [text]="'billingStatement.emptyText' | translate" />
        }
      } @else {
        <base-message kind="loading" [rows]="5" />
      }
    </section>
  `,
  styles: [`
    .ast-sum > * { background: var(--color-surface-muted); font-weight: 600; }
    @media print { .ast-screen { display: none; } }
  `],
})
export class AccountStatementComponent {
  private readonly billing = inject(BillingService);
  private readonly lang = inject(LangService);
  private readonly prefs = inject(UserPreferencesService);
  private readonly names = inject(RecordNames);
  readonly format = inject(LocalFormat);

  /** The account, from the route (`billing/accounts/:id/statement`). */
  readonly id = input.required<string>();

  readonly from = signal(monthStart(today()));
  readonly to = signal(today());
  readonly statement = signal<AccountStatement | null>(null);
  readonly error = signal<string | null>(null);

  readonly dir = computed(() => (this.lang.isRtl() ? 'rtl' : 'ltr'));
  /** Whose statement it is. */
  readonly name = computed(() => this.names.record('account', this.id()));
  protected readonly back = computed(() => `${entityFormRoute('account').join('/')}?id=${this.id()}`);
  /** The period in the Hijri calendar, for viewers who read dates in it. */
  readonly hijriPeriod = computed(() => {
    const calendar = this.prefs.calendar();
    if (calendar !== 'hijri' && calendar !== 'both') return null;
    const from = toHijri(this.from());
    const to = toHijri(this.to());
    if (!from || !to) return null;
    const lang = this.lang.current();
    const digits = this.prefs.digits();
    return `${formatHijri(from, lang, digits)} – ${formatHijri(to, lang, digits)}`;
  });

  constructor() {
    effect(() => {
      this.id();
      untracked(() => this.load());
    });
  }

  value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  load(): void {
    this.error.set(null);
    this.billing.statement(this.id(), this.from(), this.to()).subscribe({
      next: statement => this.statement.set(statement),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  print(): void {
    window.print();
  }
}
