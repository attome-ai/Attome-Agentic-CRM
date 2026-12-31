import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { ApiError, AuthService, CurrencyService, LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { AmountComponent, MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { EntityService, type SaveStep, refusalIn } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { catchError, forkJoin, map, of } from 'rxjs';

/** One stored forecast cell (`forecast_cell`). */
export interface ForecastCell {
  id: string;
  rowVersion: number;
  nodeKey: string;
  owner: string | null;
  categoryId: string;
  /** What the deals add up to. */
  pipeline: number;
  /** What somebody said instead; null while the amount follows the deals. */
  adjusted: number | null;
  quota: number | null;
}

/** One node of the forecast (a person, a team or a position) across the categories. */
export interface ForecastRow {
  nodeKey: string;
  label: string;
  /** Several people: a team, or a position with everybody below it. */
  team: boolean;
  cells: Record<string, ForecastCell>;
  quota: number | null;
}

interface Category {
  id: string;
  name: string;
  nameAr: string | null;
  counts: boolean;
}

/** A forecast period; its first and last day as `YYYY-MM-DD`. */
export interface ForecastPeriod {
  id: string;
  name: string;
  status: string;
  from: string;
  to: string;
}

/** The amount a cell stands for: what somebody said, else what the deals add up to. Pure. */
export function amountOf(cell: Pick<ForecastCell, 'adjusted' | 'pipeline'>): number {
  return cell.adjusted ?? cell.pipeline;
}

/** A row's committed total: its amounts in the categories that count in commit. Pure. */
export function commitTotal(row: ForecastRow, committing: ReadonlySet<string>): number {
  return Object.values(row.cells)
    .filter(c => committing.has(c.categoryId))
    .reduce((sum, c) => sum + amountOf(c), 0);
}

/**
 * The period to begin with: the open one that `today` is in, of several the
 * one that began last; without one the open period nearest to today. Pure.
 */
export function periodFor(periods: readonly ForecastPeriod[], today: string): ForecastPeriod | null {
  const holds = (p: ForecastPeriod) => p.from <= today && today <= p.to;
  const away = (p: ForecastPeriod) => Math.abs(Date.parse(p.from) - Date.parse(today)) || 0;
  const [first] = periods.filter(p => p.status !== 'locked')
    .sort((a, b) => Number(holds(b)) - Number(holds(a)) || away(a) - away(b) || a.to.localeCompare(b.to));
  return first ?? periods[0] ?? null;
}

const num = (v: unknown): number => (v == null || v === '' ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));

/** A record as a list or the record itself gives it. */
interface Stored {
  id: string;
  row_version: number;
  data: Record<string, unknown>;
  lookups?: Record<string, { name?: string | null }> | null;
}

function cellOf({ id, row_version, data, lookups }: Stored): ForecastCell {
  return {
    id,
    rowVersion: row_version,
    nodeKey: String(data['node_key'] ?? ''),
    owner: lookups?.['owner_ref']?.name ?? null,
    categoryId: String(data['category_ref'] ?? ''),
    pipeline: num(data['pipeline_amount']),
    adjusted: numOrNull(data['adjusted_amount']),
    quota: numOrNull(data['quota']),
  };
}

/** The most amounts of a period that are read. */
const MOST = 2000;

/** The record types a node can be, by how its key begins. */
const NODES: Readonly<Record<string, string>> = { user: PERSON, team: 'team', position: 'position' };

/**
 * The forecast (roadmap D11-T3): for a period, one row per position, team or
 * person and one column per forecast category. A cell shows the forecast
 * amount and, when somebody changed it, what the deals add up to; a row
 * shows its committed total against its target. Whoever may do so changes an
 * amount with a reason: the change with the previous and the new amount and
 * the cell at its row version are saved as one, so a refused change leaves no
 * trace and two people at once cannot overwrite each other silently. An
 * amount can be given back to the deals. A locked period only shows. Without
 * a period or amounts the page says what is missing and how to set it up.
 */
@Component({
  selector: 'xrm-forecast-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, AmountComponent, MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'forecast.title' | translate" [lead]="'forecast.lead' | translate">
        @if (periods().length) {
          @if (period()?.status === 'locked') { <base-status state="locked" /> }
          <label class="inline-field">
            <span>{{ 'forecast.period' | translate }}</span>
            <select data-testid="fc-period" (change)="chosen.set($any($event.target).value)">
              @for (p of periods(); track p.id) { <option [value]="p.id" [selected]="p.id === period()?.id">{{ p.name }}</option> }
            </select>
          </label>
        }
      </base-page-header>

      @if (problem(); as message) {
        <base-message kind="error" [text]="message" (retry)="again()" />
      } @else if (!plan.value() || (period() && !cells())) {
        <base-message kind="loading" [rows]="5" />
      } @else if (!periods().length) {
        <base-message kind="empty" icon="las la-chart-line" [heading]="'forecast.noPeriods' | translate" [text]="'forecast.noPeriodsText' | translate" data-testid="fc-no-periods">
          <xrm-add-record entity="forecast_period">{{ 'forecast.addPeriod' | translate }}</xrm-add-record>
        </base-message>
      } @else if (!rows().length) {
        <base-message kind="empty" icon="las la-chart-line" [heading]="'forecast.empty' | translate: { period: period()?.name ?? '' }" [text]="'forecast.emptyText' | translate" />
      } @else {
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th scope="col">{{ 'forecast.owner' | translate }}</th>
                @for (c of categories(); track c.id) { <th scope="col" class="num">{{ label(c) }}</th> }
                <th scope="col" class="num">{{ 'forecast.commit' | translate }}</th>
                <th scope="col" class="num">{{ 'forecast.quota' | translate }}</th>
                <th scope="col" class="num">{{ 'forecast.reached' | translate }}</th>
              </tr>
            </thead>
            <tbody>
              @for (r of rows(); track r.nodeKey) {
                <tr [attr.data-node]="r.nodeKey">
                  <th scope="row"><i [class]="r.team ? 'las la-users' : 'las la-user'" aria-hidden="true"></i> <span dir="auto">{{ r.label }}</span></th>
                  @for (c of categories(); track c.id) {
                    <td class="num">
                      @if (r.cells[c.id]; as cell) {
                        @if (mayChange()) {
                          <button type="button" class="btn-link" [attr.data-cell]="cell.id" (click)="open(cell)">{{ format.money(amount(cell)) }}</button>
                        } @else { <span [attr.data-cell]="cell.id">{{ format.money(amount(cell)) }}</span> }
                        @if (cell.adjusted !== null) { <span class="cell-muted">{{ 'forecast.fromDeals' | translate: { amount: format.money(cell.pipeline) } }}</span> }
                      } @else { — }
                    </td>
                  }
                  <td class="num" data-commit><strong>{{ format.money(commit(r)) }}</strong></td>
                  <td class="num" data-target>{{ r.quota === null ? '—' : format.money(r.quota) }}</td>
                  <td class="num" data-attainment>{{ r.quota ? format.percent(commit(r) / r.quota) : '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (amounts.value()?.more) { <p class="muted" data-testid="fc-more">{{ 'forecast.more' | translate: { count: format.number(most) } }}</p> }
      }
    </section>

    <base-modal [open]="!!editing()" [heading]="'forecast.change' | translate" [lead]="'forecast.changeLead' | translate" testId="fc-change" (closed)="close()">
      @if (editing(); as cell) {
        <form id="fc-form" class="field-stack" (submit)="$event.preventDefault(); submit(cell, box.wrong(), reason.value)">
          <p class="fc-of"><bdi>{{ who(cell) }}</bdi> · <bdi>{{ category(cell) }}</bdi></p>
          @if (refused(); as message) { <p class="notice" data-tone="danger" role="alert" data-testid="fc-refused"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
          <div class="field">
            <label for="fc-amount">{{ 'forecast.amount' | translate }}</label>
            <base-amount #box inputId="fc-amount" testId="fc-amount" required [decimals]="decimals()" [(value)]="typed" />
            <span class="hint">{{ 'forecast.fromDeals' | translate: { amount: format.money(cell.pipeline) } }}</span>
          </div>
          <label class="field">
            <span>{{ 'forecast.reason' | translate }}</span>
            <input #reason type="text" maxlength="500" dir="auto" data-testid="fc-reason" />
          </label>
          @if (cell.adjusted !== null) {
            <button type="button" class="btn-link fc-follow" data-testid="fc-follow" [disabled]="busy()" (click)="save(cell, null, reason.value)">{{ 'forecast.follow' | translate }}</button>
          }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" [disabled]="busy()" (click)="close()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="fc-form" class="btn-primary" data-testid="fc-save" [disabled]="busy()">{{ 'forecast.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: `
    th > i { color: var(--color-text-secondary); font-size: 1rem; margin-inline-end: .25rem; }
    .fc-of { margin: 0; font-weight: 600; }
    .fc-follow { justify-self: start; }
  `,
})
export class ForecastGridComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly me = inject(AuthService);
  private readonly currency = inject(CurrencyService);
  protected readonly format = inject(LocalFormat);
  protected readonly amount = amountOf;
  protected readonly most = MOST;

  private readonly turn = signal(0);
  /** The periods and categories, and what this person may do. */
  protected readonly plan = answerTo(() => this.turn(), () => forkJoin({
    periods: this.entities.list('forecast_period', { sorts: [{ field: 'starts_on', dir: 'desc' }], limit: 100 }),
    categories: this.entities.list('forecast_category', { sorts: [{ field: 'rank', dir: 'asc' }], limit: 50 }),
    mayChange: this.allowed('forecast_cell', 'update'),
    mayExplain: this.allowed('forecast_adjustment', 'create'),
  }));

  protected readonly categories = computed<Category[]>(() => (this.plan.value()?.categories.data ?? []).map(c => ({
    id: c.id,
    name: String(c.data['name'] ?? ''),
    nameAr: (c.data['name_ar'] as string | null) ?? null,
    counts: c.data['counts_in_commit'] === true,
  })));
  protected readonly periods = computed<ForecastPeriod[]>(() => (this.plan.value()?.periods.data ?? []).map(p => ({
    id: p.id, name: String(p.data['name'] ?? ''), status: String(p.data['status'] ?? 'open'),
    from: this.day(p.data['starts_on']), to: this.day(p.data['ends_on']),
  })));
  /** The period somebody chose. */
  protected readonly chosen = signal<string | null>(null);
  protected readonly period = computed(() =>
    this.periods().find(p => p.id === this.chosen()) ?? periodFor(this.periods(), this.format.today()));

  protected readonly amounts = answerTo(() => {
    const period = this.period()?.id;
    return period ? { period, turn: this.turn() } : null;
  }, ({ period }) => this.entities.list('forecast_cell', { filters: [{ field: 'period_ref', op: 'eq', value: period }], limit: MOST })
    .pipe(map(page => ({ period, cells: page.data.map(cellOf), more: page.meta.total > page.data.length }))));
  /** The amounts of the period that is shown; null while they are on their way. */
  protected readonly cells = linkedSignal<ForecastCell[] | null>(() => {
    const found = this.amounts.value();
    return found && found.period === this.period()?.id ? found.cells : null;
  });
  /** Why nothing can be shown. */
  protected readonly problem = computed(() =>
    (this.plan.value() ? null : this.plan.error()) ?? (this.cells() || this.amounts.loading() ? null : this.amounts.error()));

  protected readonly mayChange = computed(() => {
    const plan = this.plan.value();
    return !!plan?.mayChange && plan.mayExplain && this.period()?.status !== 'locked';
  });
  private readonly committing = computed(() => new Set(this.categories().filter(c => c.counts).map(c => c.id)));
  protected readonly decimals = computed(() => this.currency.decimals(null));

  protected readonly rows = computed<ForecastRow[]>(() => {
    const byNode = new Map<string, ForecastRow>();
    for (const cell of this.cells() ?? []) {
      const row = byNode.get(cell.nodeKey)
        ?? { nodeKey: cell.nodeKey, label: this.who(cell), team: !cell.nodeKey.startsWith('user:'), cells: {}, quota: null };
      row.cells[cell.categoryId] = cell;
      row.quota ??= cell.quota;
      byNode.set(cell.nodeKey, row);
    }
    return [...byNode.values()].sort((a, b) => Number(b.team) - Number(a.team) || compareText(a.label, b.label, this.lang.intlLocale()));
  });

  /** The amount that is being changed. */
  protected readonly editing = signal<ForecastCell | null>(null);
  protected readonly typed = signal<number | null>(null);
  protected readonly busy = signal(false);
  /** Why the last change was not kept; what was typed is still there. */
  protected readonly refused = signal<string | null>(null);

  protected again(): void { this.turn.update(turn => turn + 1); }

  protected label(c: Category): string {
    return this.lang.current() === 'ar' && c.nameAr ? c.nameAr : c.name;
  }

  protected category(cell: ForecastCell): string {
    const category = this.categories().find(c => c.id === cell.categoryId);
    return category ? this.label(category) : '';
  }

  protected commit(row: ForecastRow): number {
    return commitTotal(row, this.committing());
  }

  protected open(cell: ForecastCell): void {
    this.typed.set(amountOf(cell));
    this.refused.set(null);
    this.editing.set(cell);
  }

  /** Not while it is being saved: a refusal would be said to nobody. */
  protected close(): void { if (!this.busy()) this.editing.set(null); }

  protected submit(cell: ForecastCell, wrong: boolean, reason: string): void {
    const amount = this.typed();
    if (wrong || amount === null) this.refused.set(this.lang.translate('forecast.noAmount'));
    else this.save(cell, amount, reason);
  }

  /** Gives the cell the amount `to`, with the reason; null lets it follow the deals again. */
  protected save(cell: ForecastCell, to: number | null, reason: string): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.refused.set(null);
    this.send(cell, to, reason, true);
  }

  /**
   * Keeps what the amount was, what it is now and why together with the new
   * amount, all or nothing. The nightly count may have written the cell since
   * it was read: `again` lets the change go once more then.
   */
  private send(cell: ForecastCell, to: number | null, reason: string, again: boolean): void {
    this.entities.saveTogether(this.stepsFor(cell, to, reason)).subscribe({
      next: answer => {
        const refusal = refusalIn(answer);
        if (refusal?.error.kind === 'version_conflict') { this.readAgain(cell, to, reason, again); return; }
        this.busy.set(false);
        if (refusal) { this.refused.set(this.lang.errorText(refusal.error)); return; }
        const version = answer.results.find(result => result.ref === 'cell')?.body?.row_version ?? cell.rowVersion + 1;
        this.put({ ...cell, adjusted: to, rowVersion: version });
        this.editing.set(null);
      },
      error: (e: ApiError) => { this.busy.set(false); this.refused.set(this.lang.errorText(e)); },
    });
  }

  private stepsFor(cell: ForecastCell, to: number | null, reason: string): SaveStep[] {
    return [
      { ref: 'change', method: 'create', entity: 'forecast_adjustment', body: {
        cell_ref: cell.id, amount: to ?? cell.pipeline, previous_amount: amountOf(cell), reason: reason.trim() || null,
        adjusted_at: new Date().toISOString(), adjusted_by: this.me.userId(),
      } },
      { ref: 'cell', method: 'update', entity: 'forecast_cell', id: cell.id, if_match: cell.rowVersion, body: { adjusted_amount: to } },
    ];
  }

  /** Somebody else wrote the cell first: where the amount is still the one that was shown the change goes again, else the dialog says what it is now. */
  private readAgain(cell: ForecastCell, to: number | null, reason: string, again: boolean): void {
    this.entities.get('forecast_cell', cell.id).subscribe({
      next: record => {
        const now = { ...cellOf(record), owner: cell.owner };
        if (again && amountOf(now) === amountOf(cell)) { this.send(now, to, reason, false); return; }
        this.busy.set(false);
        this.put(now);
        this.editing.set(now);
        this.refused.set(this.lang.translate('forecast.meanwhile', { amount: this.format.money(amountOf(now)) }));
      },
      error: (e: ApiError) => { this.busy.set(false); this.refused.set(this.lang.errorText(e)); },
    });
  }

  private put(cell: ForecastCell): void {
    this.cells.update(all => all?.map(one => one.id === cell.id ? cell : one) ?? null);
  }

  /** The name of the person, the team or the position (`user:{id}`, `team:{id}`, `position:{id}`); any other key as it is. */
  protected who(cell: ForecastCell): string {
    const [kind = '', id = ''] = cell.nodeKey.split(':');
    const type = NODES[kind];
    if (cell.owner || !type) return cell.owner || cell.nodeKey;
    const name = this.names.record(type, id);
    return name || (name === undefined ? '…' : this.lang.translate('names.record'));
  }

  /** Whether this person may do `action`; no without the rights to see the record type at all. */
  private allowed(entity: string, action: string) {
    return this.entities.getSchema(entity).pipe(map(schema => actionAllowed(schema.allowed_actions, action)), catchError(() => of(false)));
  }

  private day(value: unknown): string {
    return value ? this.format.dayOf(String(value)) : '';
  }
}
