import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { forkJoin } from 'rxjs';
import { switchMap } from 'rxjs/operators';

/** One stored forecast cell (`forecast_cell`). */
export interface ForecastCell {
  id: string;
  rowVersion: number;
  nodeKey: string;
  owner: string | null;
  categoryId: string;
  pipeline: number;
  adjusted: number;
  quota: number | null;
}

/** One node of the forecast (a person or a position) across the categories. */
export interface ForecastRow {
  nodeKey: string;
  label: string;
  /** A position holds everybody below it as well. */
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

interface Period {
  id: string;
  name: string;
  status: string;
}

/** A row's committed total: its adjusted amounts in the categories that count in commit. Pure. */
export function commitTotal(row: ForecastRow, committing: ReadonlySet<string>): number {
  return Object.values(row.cells)
    .filter(c => committing.has(c.categoryId))
    .reduce((sum, c) => sum + c.adjusted, 0);
}

const num = (v: unknown): number => (v == null || v === '' ? 0 : Number(v));

/**
 * The forecast (roadmap D11-T3): for a period, one row per position or
 * person and one column per forecast category. A cell shows the forecast
 * amount and, when somebody changed it, what the deals add up to; a row
 * shows its committed total against its target. A manager changes an amount
 * with a reason: the change is kept (the previous and the new amount) and
 * the cell takes the new amount at its row version, so two people at once
 * cannot overwrite each other silently. A locked period only shows. Without
 * a period or amounts the page says what is missing and how to set it up.
 */
@Component({
  selector: 'xrm-forecast-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'forecast.title' | translate" [lead]="'forecast.lead' | translate">
        @if (periods().length) {
          @if (period()?.status === 'locked') { <base-status state="locked" /> }
          <label class="inline-field">
            <span>{{ 'forecast.period' | translate }}</span>
            <select data-testid="fc-period" (change)="choose($any($event.target).value)">
              @for (p of periods(); track p.id) { <option [value]="p.id" [selected]="p.id === periodId()">{{ p.name }}</option> }
            </select>
          </label>
        }
      </base-page-header>
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      @if (failed(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else if (loading()) {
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
                        @if (open()) {
                          <button type="button" class="btn-link" [attr.data-cell]="cell.id" (click)="editing.set(cell)">{{ format.money(cell.adjusted) }}</button>
                        } @else { <span [attr.data-cell]="cell.id">{{ format.money(cell.adjusted) }}</span> }
                        @if (cell.adjusted !== cell.pipeline) { <span class="cell-muted">{{ 'forecast.fromDeals' | translate: { amount: format.money(cell.pipeline) } }}</span> }
                      } @else { — }
                    </td>
                  }
                  <td class="num" data-commit><strong>{{ format.money(commit(r)) }}</strong></td>
                  <td class="num">{{ r.quota === null ? '—' : format.money(r.quota) }}</td>
                  <td class="num" data-attainment>{{ r.quota ? format.percent(commit(r) / r.quota) : '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </section>

    <base-modal [open]="!!editing()" [heading]="'forecast.change' | translate" [lead]="'forecast.changeLead' | translate" testId="fc-change" (closed)="editing.set(null)">
      @if (editing(); as cell) {
        <form id="fc-form" class="field-stack" (submit)="$event.preventDefault(); save(cell, amount.value, reason.value)">
          <label class="field">
            <span>{{ 'forecast.amount' | translate }}</span>
            <input #amount type="number" step="any" required [value]="cell.adjusted" />
            <span class="hint">{{ 'forecast.fromDeals' | translate: { amount: format.money(cell.pipeline) } }}</span>
          </label>
          <label class="field">
            <span>{{ 'forecast.reason' | translate }}</span>
            <input #reason type="text" maxlength="500" dir="auto" />
          </label>
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="editing.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="fc-form" class="btn-primary" [disabled]="busy()">{{ 'forecast.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: 'th > i { color: var(--color-text-secondary); font-size: 1rem; margin-inline-end: .25rem; }',
})
export class ForecastGridComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  readonly format = inject(LocalFormat);

  readonly periods = signal<Period[]>([]);
  readonly periodId = signal<string | null>(null);
  readonly categories = signal<Category[]>([]);
  readonly cells = signal<ForecastCell[]>([]);
  readonly editing = signal<ForecastCell | null>(null);
  readonly busy = signal(false);
  readonly loading = signal(true);
  /** Why nothing could be shown. */
  readonly failed = signal<string | null>(null);
  /** Why a change was not kept. */
  readonly error = signal<string | null>(null);

  readonly period = computed(() => this.periods().find(p => p.id === this.periodId()) ?? null);
  readonly open = computed(() => this.period()?.status !== 'locked');
  private readonly committing = computed(() => new Set(this.categories().filter(c => c.counts).map(c => c.id)));

  readonly rows = computed<ForecastRow[]>(() => {
    const byNode = new Map<string, ForecastRow>();
    for (const cell of this.cells()) {
      const row = byNode.get(cell.nodeKey)
        ?? { nodeKey: cell.nodeKey, label: this.who(cell), team: cell.nodeKey.startsWith('position:'), cells: {}, quota: null };
      row.cells[cell.categoryId] = cell;
      if (row.quota === null && cell.quota !== null) row.quota = cell.quota;
      byNode.set(cell.nodeKey, row);
    }
    return [...byNode.values()].sort((a, b) => Number(b.team) - Number(a.team) || a.label.localeCompare(b.label));
  });

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.failed.set(null);
    forkJoin({
      periods: this.entities.list('forecast_period', { sorts: [{ field: 'starts_on', dir: 'desc' }], limit: 24 }),
      categories: this.entities.list('forecast_category', { sorts: [{ field: 'rank', dir: 'asc' }], limit: 50 }),
    }).subscribe({
      next: ({ periods, categories }) => {
        this.categories.set(categories.data.map(c => ({
          id: c.id,
          name: String(c.data['name'] ?? ''),
          nameAr: (c.data['name_ar'] as string | null) ?? null,
          counts: c.data['counts_in_commit'] === true,
        })));
        const list = periods.data.map(p => ({
          id: p.id, name: String(p.data['name'] ?? ''), status: String(p.data['status'] ?? 'open'),
        }));
        this.periods.set(list);
        const first = list.find(p => p.status === 'open') ?? list[0];
        if (first) this.choose(first.id); else this.loading.set(false);
      },
      error: (e: ApiError) => { this.loading.set(false); this.failed.set(this.lang.errorText(e)); },
    });
  }

  label(c: Category): string {
    return this.lang.current() === 'ar' && c.nameAr ? c.nameAr : c.name;
  }

  commit(row: ForecastRow): number {
    return commitTotal(row, this.committing());
  }

  choose(id: string): void {
    this.periodId.set(id);
    this.editing.set(null);
    this.loading.set(true);
    this.failed.set(null);
    this.entities.list('forecast_cell', {
      filters: [{ field: 'period_ref', op: 'eq', value: id }],
      limit: 1000,
    }).subscribe({
      next: page => {
        if (this.periodId() !== id) return;
        this.loading.set(false);
        this.cells.set(page.data.map(r => ({
          id: r.id,
          rowVersion: r.row_version,
          nodeKey: String(r.data['node_key'] ?? ''),
          owner: r.lookups?.['owner_ref']?.name ?? null,
          categoryId: String(r.data['category_ref'] ?? ''),
          pipeline: num(r.data['pipeline_amount']),
          adjusted: num(r.data['adjusted_amount']),
          quota: r.data['quota'] == null ? null : num(r.data['quota']),
        })));
      },
      error: (e: ApiError) => { this.loading.set(false); this.failed.set(this.lang.errorText(e)); },
    });
  }

  /** Keeps the adjustment, then moves the cell to the new amount at its version. */
  save(cell: ForecastCell, value: string, reason: string): void {
    const amount = Number(value);
    if (!value.trim() || !Number.isFinite(amount)) return;
    this.busy.set(true);
    this.error.set(null);
    this.entities.create('forecast_adjustment', {
      cell_ref: cell.id,
      amount,
      previous_amount: cell.adjusted,
      reason: reason.trim() || null,
      adjusted_at: new Date().toISOString().slice(0, 10),
    }).pipe(
      switchMap(() => this.entities.update('forecast_cell', cell.id, { adjusted_amount: amount }, cell.rowVersion)),
    ).subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.cells.update(all => all.map(c => c.id === cell.id ? { ...c, adjusted: amount, rowVersion: c.rowVersion + 1 } : c));
      },
      error: (e: ApiError) => { this.busy.set(false); this.editing.set(null); this.error.set(this.lang.errorText(e)); },
    });
  }

  /** The person's or the position's name (`user:{id}`, `position:{id}`). */
  private who(cell: ForecastCell): string {
    const [kind, id = ''] = cell.nodeKey.split(':');
    return cell.owner ?? (this.names.record(kind === 'position' ? 'position' : PERSON, id) || '');
  }
}
