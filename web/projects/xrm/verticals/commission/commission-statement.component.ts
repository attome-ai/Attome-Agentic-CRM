import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ApiError, DayPipe, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';

/** One explanation step: a catalogue key under `commission.` and its values. */
export interface StatementStep {
  key: string;
  values: Record<string, string>;
}

/** `attome_commission::statement::CommissionStatementRow`. */
export interface StatementRow {
  id: string;
  /** `line`, `adjustment` or `clawback`. */
  kind: string;
  participant_id: string | null;
  run_id: string | null;
  component_id: string | null;
  credit_id: string | null;
  /** Absent when the reader may not see pay amounts. */
  amount: string | null;
  /** A line's steps; an adjustment's reason. */
  explanation: StatementStep[] | string | null;
}

interface Period {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
}

/**
 * My commission statement (roadmap F10-T15): pick a period and see each
 * statement line, adjustment and clawback with how it was worked out. A
 * line's explanation is the engine's own steps (rate, tier, gate, cap),
 * shown from the catalogue so it reads in Arabic too; the server decides
 * which rows and amounts the reader sees. Periods show in the reader's
 * calendar (Gregorian, Hijri or both) and the page runs right to left in
 * Arabic.
 */
@Component({
  selector: 'xrm-commission-statement',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppMissingComponent, DayPipe, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack" [attr.dir]="dir()">
      <base-page-header [heading]="'commission.statement.title' | translate" [lead]="'commission.statement.lead' | translate">
        @if (periods().length) {
          <label class="inline-field">
            <span>{{ 'commission.statement.period' | translate }}</span>
            <select (change)="choose($any($event.target).value)">
              @for (p of periods(); track p.id) {
                <option [value]="p.id" [selected]="p.id === periodId()" [attr.data-period]="p.id">{{ p.name }} · {{ p.startsOn | day }} – {{ p.endsOn | day }}</option>
              }
            </select>
          </label>
        }
      </base-page-header>

      @if (missing()) {
        <xrm-app-missing />
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="retry()" />
      } @else if (loading()) {
        <base-message kind="loading" [rows]="4" />
      } @else if (!periods().length) {
        <base-message kind="empty" icon="las la-hand-holding-usd" [heading]="'commission.statement.noPeriods' | translate" [text]="'commission.statement.noPeriodsText' | translate" />
      } @else if (!rows().length) {
        <base-message kind="empty" icon="las la-hand-holding-usd" [heading]="'commission.statement.empty' | translate" [text]="'commission.statement.emptyText' | translate" />
      } @else {
        @if (total() !== null) {
          <div class="figures">
            <div class="figure" data-total>
              <span class="figure-name">{{ 'commission.statement.total' | translate }}</span>
              <span class="figure-value">{{ format.money(total(), null, true) }}</span>
            </div>
          </div>
        }
        <ul class="card row-list">
          @for (r of rows(); track r.id) {
            <li [attr.data-row]="r.id">
              <div class="row-text">
                <strong>{{ 'commission.statement.kind.' + r.kind | translate }}</strong>
                @if (note(r); as text) { <span class="row-note" dir="auto">{{ text }}</span> }
                @if (steps(r); as list) {
                  @if (list.length) {
                    <details>
                      <summary>{{ 'commission.statement.how' | translate }}</summary>
                      <ol>
                        @for (s of list; track $index) { <li data-step>{{ s.key | translate: s.values }}</li> }
                      </ol>
                    </details>
                  }
                }
              </div>
              <strong class="cs-amount">{{ r.amount === null ? ('commission.statement.hidden' | translate) : format.money(r.amount, null, true) }}</strong>
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: [`
    .cs-amount { font-variant-numeric: tabular-nums; white-space: nowrap; }
    summary { color: var(--color-accent-hover); font-size: var(--text-label); cursor: pointer; }
    ol { margin-block: .375rem 0; padding-inline-start: 1.25rem; }
  `],
})
export class CommissionStatementComponent {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  readonly format = inject(LocalFormat);

  readonly periods = signal<Period[]>([]);
  readonly periodId = signal<string | null>(null);
  readonly rows = signal<StatementRow[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** The app this page belongs to is not installed here. */
  readonly missing = signal(false);
  readonly dir = computed(() => (this.lang.isRtl() ? 'rtl' : 'ltr'));

  /** What the period comes to; null when this person may not see an amount in it. */
  readonly total = computed(() => {
    const amounts = this.rows().map(r => r.amount);
    return amounts.every(a => a !== null) ? amounts.reduce((sum, a) => sum + Number(a), 0) : null;
  });

  constructor() {
    this.loadPeriods();
  }

  retry(): void {
    const id = this.periodId();
    if (id) this.choose(id); else this.loadPeriods();
  }

  private loadPeriods(): void {
    this.loading.set(true);
    this.error.set(null);
    this.entities.list('comp_period', {
      sorts: [{ field: 'starts_on', dir: 'desc' }],
      limit: 24,
    }).subscribe({
      next: page => {
        const periods = page.data.map(r => ({
          id: r.id,
          name: String(r.data['fiscal_period'] ?? ''),
          startsOn: String(r.data['starts_on'] ?? ''),
          endsOn: String(r.data['ends_on'] ?? ''),
        }));
        this.periods.set(periods);
        const today = new Date().toISOString().slice(0, 10);
        const current = periods.find(p => p.startsOn <= today && today <= p.endsOn) ?? periods[0];
        if (current) this.choose(current.id); else this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.loading.set(false);
        if (e.status === 404) this.missing.set(true);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  choose(id: string): void {
    this.periodId.set(id);
    this.rows.set([]);
    this.error.set(null);
    this.loading.set(true);
    this.sdk.get<{ items: StatementRow[] }>('/api/v1/commission/statements/me', { query: { period_id: id, page_size: '200' } })
      .subscribe({
        next: page => { this.loading.set(false); if (this.periodId() === id) this.rows.set(page.items); },
        error: (e: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(e)); },
      });
  }

  /** A line's explanation steps. */
  steps(row: StatementRow): StatementStep[] | null {
    return Array.isArray(row.explanation) ? row.explanation : null;
  }

  /** An adjustment's reason. */
  note(row: StatementRow): string | null {
    return typeof row.explanation === 'string' ? row.explanation : null;
  }
}
