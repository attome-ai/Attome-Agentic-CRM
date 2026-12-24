import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, MessageComponent, MonthComponent, MonthEntry, PageHeaderComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { catchError, forkJoin, of } from 'rxjs';

/** A campaign as the calendar shows it (`campaign`, marketing pack). */
export interface CalendarCampaign {
  id: string;
  name: string;
  type: string | null;
  status: string | null;
  start: string | null;
  end: string | null;
  budget: number | null;
}

/** A marketing event (`marketing_event`). */
export interface CalendarEvent {
  id: string;
  name: string;
  nameAr: string | null;
  start: string | null;
  campaignId: string | null;
}

/** A budget line (`budget_line`, finance pack) as far as the calendar needs it. */
export interface CampaignBudgetLine {
  campaignCode: string | null;
  amount: number;
  actual: number;
}

/** One entry on one day of the calendar. */
export interface CalendarEntry {
  kind: 'campaign_start' | 'campaign_end' | 'event';
  id: string;
  label: string;
  day: string;
}

/** Budget against actual for one campaign. */
export interface BudgetRow {
  campaignId: string;
  name: string;
  budget: number | null;
  planned: number;
  actual: number;
  /** Budget (else planned lines) less actual; positive is left to spend. */
  remaining: number | null;
}

const num = (v: unknown): number => (v == null || v === '' ? 0 : Number(v) || 0);
const day = (iso: string | null): string | null => (iso && iso.length >= 10 ? iso.slice(0, 10) : null);

/** The first and last day (`YYYY-MM-DD`) of `month` (1-12) in `year`. Pure. */
export function monthRange(year: number, month: number): { first: string; last: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { first: `${year}-${pad(month)}-01`, last: `${year}-${pad(month)}-${pad(lastDay)}` };
}

/**
 * The entries in [first, last]: each campaign's start and end and each
 * event's start that fall in the month, sorted by day then label. Pure.
 */
export function entriesForMonth(
  campaigns: readonly CalendarCampaign[],
  events: readonly CalendarEvent[],
  first: string,
  last: string,
  eventLabel: (e: CalendarEvent) => string = e => e.name,
): CalendarEntry[] {
  const inMonth = (d: string | null): d is string => !!d && d >= first && d <= last;
  const out: CalendarEntry[] = [];
  for (const c of campaigns) {
    const start = day(c.start);
    const end = day(c.end);
    if (inMonth(start)) out.push({ kind: 'campaign_start', id: c.id, label: c.name, day: start });
    if (inMonth(end) && end !== start) out.push({ kind: 'campaign_end', id: c.id, label: c.name, day: end });
  }
  for (const e of events) {
    const start = day(e.start);
    if (inMonth(start)) out.push({ kind: 'event', id: e.id, label: eventLabel(e), day: start });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.label.localeCompare(b.label));
}

/**
 * Budget against actual per campaign: the campaign's own budget, the budget
 * lines that name it (by id or by name in `campaign_code`) as planned and
 * actual, and what is left. Pure.
 */
export function budgetRows(
  campaigns: readonly CalendarCampaign[],
  lines: readonly CampaignBudgetLine[],
): BudgetRow[] {
  return campaigns.map(c => {
    const keys = new Set([c.id.toLowerCase(), c.name.trim().toLowerCase()]);
    const mine = lines.filter(l => l.campaignCode && keys.has(l.campaignCode.trim().toLowerCase()));
    const planned = mine.reduce((sum, l) => sum + l.amount, 0);
    const actual = mine.reduce((sum, l) => sum + l.actual, 0);
    const base = c.budget ?? (mine.length ? planned : null);
    return {
      campaignId: c.id,
      name: c.name,
      budget: c.budget,
      planned,
      actual,
      remaining: base === null ? null : base - actual,
    };
  });
}

/**
 * The marketing calendar (roadmap E29-T1): the month with each campaign's
 * first and last day and the events in it, every entry a link to its record,
 * and below it each campaign's budget against what it has spent — its own
 * budget, the finance budget lines that name it (`campaign_code`, the
 * campaign's id or name) as planned, and their actuals. A deployment without
 * the finance pack shows the campaign budgets alone. Records show as the
 * reader may read them.
 */
@Component({
  selector: 'xrm-marketing-calendar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, AppMissingComponent, CellDirective, DataTableComponent, MessageComponent, MonthComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'marketingCalendar.title' | translate" [lead]="'marketingCalendar.lead' | translate">
        <xrm-add-record entity="marketing_event">{{ 'marketingCalendar.addEvent' | translate }}</xrm-add-record>
        <xrm-add-record entity="campaign" main>{{ 'marketingCalendar.addCampaign' | translate }}</xrm-add-record>
      </base-page-header>

      @if (missing()) {
        <xrm-app-missing />
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else {
        <base-month [(month)]="month" [entries]="entries()" [loading]="loading()" [emptyText]="'marketingCalendar.nothing' | translate" />

        <section aria-labelledby="mc-budget-title">
          <div class="section-header"><h2 id="mc-budget-title">{{ 'marketingCalendar.budgetVsActual' | translate }}</h2></div>
          <base-data-table [label]="'marketingCalendar.budgetVsActual' | translate" [columns]="columns()" [rows]="loading() ? null : budget()" rowKey="campaignId"
                           testId="mc-budget" [emptyHeading]="'marketingCalendar.noCampaigns' | translate">
            <ng-template [baseCell]="budget()" column="name" let-row>
              <a class="cell-link" [routerLink]="['/xrm/entity/campaign/form']" [queryParams]="{ id: row.campaignId }" dir="auto">{{ row.name }}</a>
            </ng-template>
            <ng-template [baseCell]="budget()" column="remaining" let-row>
              @if (row.remaining === null) { — } @else if (row.remaining < 0) {
                <span class="mc-over">{{ 'marketingCalendar.over' | translate: { amount: format.money(-row.remaining) } }}</span>
              } @else { {{ format.money(row.remaining) }} }
            </ng-template>
          </base-data-table>
        </section>
      }
    </section>
  `,
  styles: '.mc-over { color: var(--color-danger); font-weight: 600; }',
})
export class MarketingCalendarComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  readonly format = inject(LocalFormat);

  /** The month shown, `YYYY-MM`. */
  readonly month = signal(new Date().toISOString().slice(0, 7));
  readonly campaigns = signal<CalendarCampaign[]>([]);
  readonly events = signal<CalendarEvent[]>([]);
  readonly lines = signal<CampaignBudgetLine[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** The app this page belongs to is not installed here. */
  readonly missing = signal(false);

  private readonly range = computed(() => {
    const [year, month] = this.month().split('-').map(Number);
    return monthRange(year, month);
  });

  readonly entries = computed<MonthEntry[]>(() => {
    const { first, last } = this.range();
    const ar = this.lang.current() === 'ar';
    const starts = new Map(this.events().map(e => [e.id, e.start]));
    return entriesForMonth(this.campaigns(), this.events(), first, last, e => (ar && e.nameAr) ? e.nameAr : e.name).map(e => ({
      id: e.id,
      day: e.day,
      label: e.label,
      note: e.kind === 'event' ? this.format.time(starts.get(e.id)) : this.lang.translate(`marketingCalendar.${e.kind}`),
      tone: e.kind === 'event' ? 'info' : 'accent',
      link: `/xrm/entity/${e.kind === 'event' ? 'marketing_event' : 'campaign'}/form`,
      params: { id: e.id },
    }));
  });

  /** Budget against actual for the campaigns running in the month. */
  readonly budget = computed(() => {
    const { first, last } = this.range();
    const running = this.campaigns().filter(c => {
      const start = day(c.start) ?? first;
      const end = day(c.end) ?? start;
      return start <= last && end >= first;
    });
    return budgetRows(running, this.lines());
  });

  readonly columns = computed<DataColumn<BudgetRow>[]>(() => [
    { key: 'name', label: this.lang.translate('marketingCalendar.campaign') },
    { key: 'budget', label: this.lang.translate('marketingCalendar.budget'), kind: 'money' },
    { key: 'planned', label: this.lang.translate('marketingCalendar.planned'), kind: 'money', wideOnly: true },
    { key: 'actual', label: this.lang.translate('marketingCalendar.actual'), kind: 'money' },
    { key: 'remaining', label: this.lang.translate('marketingCalendar.remaining'), kind: 'money' },
  ]);

  constructor() {
    effect(() => {
      this.month();
      untracked(() => this.load());
    });
  }

  load(): void {
    const month = this.month();
    const { first, last } = this.range();
    this.error.set(null);
    this.loading.set(true);
    forkJoin({
      campaigns: this.entities.list('campaign', {
        filters: [{ field: 'start_date', op: 'lte', value: last }],
        sorts: [{ field: 'start_date', dir: 'desc' }],
        limit: 200,
      }),
      events: this.entities.list('marketing_event', {
        filters: [
          { field: 'starts_at', op: 'gte', value: first },
          { field: 'starts_at', op: 'lte', value: `${last}T23:59:59Z` },
        ],
        sorts: [{ field: 'starts_at', dir: 'asc' }],
        limit: 200,
      }).pipe(catchError(() => of(null))),
      // The finance pack's budget lines; a deployment without it has none.
      lines: this.entities.list('budget_line', {
        filters: [{ field: 'campaign_code', op: 'is_not_null' }],
        limit: 500,
      }).pipe(catchError(() => of(null))),
    }).subscribe({
      next: ({ campaigns, events, lines }) => {
        // Another month was asked for meanwhile.
        if (this.month() !== month) return;
        this.loading.set(false);
        this.campaigns.set(campaigns.data.map(c => ({
          id: c.id,
          name: String(c.data['name'] ?? ''),
          type: (c.data['campaign_type'] as string | null) ?? null,
          status: (c.data['status'] as string | null) ?? null,
          start: (c.data['start_date'] as string | null) ?? null,
          end: (c.data['end_date'] as string | null) ?? null,
          budget: c.data['budget'] == null || c.data['budget'] === '' ? null : num(c.data['budget']),
        })));
        this.events.set((events?.data ?? []).map(e => ({
          id: e.id,
          name: String(e.data['name'] ?? ''),
          nameAr: (e.data['name_ar'] as string | null) ?? null,
          start: (e.data['starts_at'] as string | null) ?? null,
          campaignId: (e.data['campaign_ref'] as string | null) ?? null,
        })));
        this.lines.set((lines?.data ?? []).map(l => ({
          campaignCode: (l.data['campaign_code'] as string | null) ?? null,
          amount: num(l.data['amount']),
          actual: num(l.data['actual']),
        })));
      },
      error: (e: ApiError) => {
        if (this.month() !== month) return;
        this.loading.set(false);
        if (e.status === 404) this.missing.set(true);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }
}
