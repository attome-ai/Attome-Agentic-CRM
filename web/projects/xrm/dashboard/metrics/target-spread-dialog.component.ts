import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { EntityService, targetOf } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { choicesOf } from '@attome/xrm/core/entity/shared';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { MetricService, ScorecardItem, SpreadResult } from '@attome/xrm/dashboard/data';
import { DashboardWords } from '../viewer/words/dashboard-words';
import { TypeWords } from '../viewer/words/type-words';
import { METRIC } from './metric-values.component';

/** One part of the target: who or what gets it, and how much of it in percent. */
export interface Share { member: string; percent: number | null }

/** A field with more choices than this starts with one empty row instead of a row per choice. */
const LISTED = 12;

/** How far the shares may be from the whole, as the server asks. */
const TOLERANCE = 0.001;

/**
 * The shares as fractions of one, for the server; null while they do not add
 * up to the whole, or one says how much but not for whom. A row without a
 * percentage gets nothing and is left out; two rows for the same count
 * together. Pure.
 */
export function sharesBody(rows: readonly Share[]): Record<string, number> | null {
  const given = rows.filter(row => row.percent !== null);
  if (!given.length || given.some(row => !row.member.trim() || !Number.isFinite(row.percent) || Number(row.percent) < 0)) return null;
  const body: Record<string, number> = {};
  // To a ten-thousandth of a percent: 33.3 / 100 is a little less than 0.333, and three of those are too few for the server.
  for (const { member, percent } of given) body[member.trim()] = Math.round((body[member.trim()] ?? 0) * 1e6 + Number(percent) * 1e4) / 1e6;
  const sum = Object.values(body).reduce((all, share) => all + share, 0);
  return Math.abs(sum - 1) > TOLERANCE ? null : body;
}

/** What one row's share of `total` comes to. Pure. */
export function part(total: number | null, { percent }: Share): number | null {
  return total === null || percent === null ? null : Math.round(total * percent) / 100;
}

/** Sets a metric's target for one period and divides it among the choices of a field, by shares or as last year went. */
@Component({
  selector: 'xrm-target-spread-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" wide testId="target-spread" [heading]="'metricViews.spread.title' | translate" [lead]="names.shipped(item().name) + ' · ' + period()" (closed)="closed.emit(null)">
      @if (fault(); as text) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p>
      }
      @if (!dimensions() || type.schema() === undefined) {
        @if (!fault()) { <base-message kind="loading" /> }
      } @else if (!fields().length) {
        <base-message kind="empty" icon="las la-project-diagram" [heading]="'metricViews.spread.noFields' | translate" [text]="'metricViews.spread.noFieldsText' | translate" />
      } @else {
        <form id="target-spread-form" class="field-stack" (submit)="$event.preventDefault(); save()">
          <div class="form-row-2">
            <label class="field"><span>{{ 'metricViews.spread.total' | translate }}</span>
              <span class="money-field">
                <input type="number" step="any" required data-testid="spread-total" [value]="total() ?? ''" (input)="total.set(number($event))" />
                @if (item().unit; as unit) { <span class="money-code">{{ unit }}</span> }
              </span>
            </label>
            <label class="field"><span>{{ 'metricViews.spread.dimension' | translate }}</span>
              <select data-testid="spread-dimension" (change)="choose($any($event.target).value)">
                @for (field of fields(); track field.name) { <option [value]="field.name" [selected]="field.name === dimension()">{{ field.display_name }}</option> }
              </select>
            </label>
          </div>
          <fieldset class="choice-cards">
            <legend>{{ 'metricViews.spread.method' | translate }}</legend>
            @for (one of methods; track one) {
              <label>
                <input type="radio" name="spread-method" [value]="one" [checked]="method() === one" (change)="method.set(one)" />
                <span>{{ 'metricViews.spread.by.' + one | translate }}</span>
                <span class="hint">{{ 'metricViews.spread.byHint.' + one | translate }}</span>
              </label>
            }
          </fieldset>
          @if (method() === 'share') {
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ field()?.display_name }}</th>
                    <th scope="col" class="num">{{ 'metricViews.spread.percent' | translate }}</th>
                    <th scope="col" class="num">{{ 'metricViews.scorecard.target' | translate }}</th>
                    <th scope="col"><span class="visually-hidden">{{ 'ui.actions' | translate }}</span></th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of rows(); track $index; let at = $index) {
                    <tr data-testid="spread-row">
                      <td>
                        @if (link(); as entity) {
                          <xrm-record-picker [entity]="entity" [label]="field()?.display_name ?? ''" [value]="row.member" (valueChange)="set(at, { member: $event ?? '' })" />
                        } @else if (choices(); as options) {
                          <select [attr.aria-label]="field()?.display_name" (change)="set(at, { member: $any($event.target).value })">
                            <option value="" [selected]="!row.member">{{ 'metricViews.spread.choose' | translate }}</option>
                            @for (one of options; track one.value) { <option [value]="one.value" [selected]="one.value === row.member">{{ one.label }}</option> }
                          </select>
                        } @else {
                          <input type="text" [attr.aria-label]="field()?.display_name" [value]="row.member" (input)="set(at, { member: $any($event.target).value })" />
                        }
                      </td>
                      <td class="num">
                        <input type="number" step="any" min="0" max="100" [attr.aria-label]="'metricViews.spread.percent' | translate"
                               [value]="row.percent ?? ''" (input)="set(at, { percent: number($event) })" />
                      </td>
                      <td class="num">{{ words.metric(part(total(), row), item().unit) }}</td>
                      <td class="actions">
                        <button type="button" class="icon-btn" [attr.aria-label]="'metricViews.spread.remove' | translate" (click)="remove(at)"><i class="las la-times" aria-hidden="true"></i></button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="btn-row-inline">
              <button type="button" class="btn btn-sm" data-testid="spread-add" (click)="add()">
                <i class="las la-plus" aria-hidden="true"></i>{{ 'metricViews.spread.addMember' | translate }}
              </button>
              <span role="status" data-testid="spread-sum" [class.field-error]="!shares()">{{ 'metricViews.spread.sum' | translate: { sum: format.number(sum()) } }}</span>
            </div>
          }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="target-spread-form" class="btn-primary" data-testid="spread-save" [disabled]="!ready()">{{ 'metricViews.spread.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: `
    td input[type='number'] { inline-size: 6.5rem; text-align: end; }
    td { vertical-align: middle; }
  `,
})
export class TargetSpreadDialogComponent implements OnInit {
  private readonly metrics = inject(MetricService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  protected readonly names = inject(EntityNames);
  protected readonly words = inject(DashboardWords);
  protected readonly format = inject(LocalFormat);

  /** The metric with the period and the target it has now. */
  readonly item = input.required<ScorecardItem>();
  /** What was set, or null when nothing was. */
  readonly closed = output<SpreadResult | null>();

  protected readonly methods = ['share', 'last_year'] as const;
  protected readonly part = part;
  protected readonly fault = signal('');
  private readonly entity = signal('');
  /** The fields the metric is broken down by; null until its record is read. */
  protected readonly dimensions = signal<readonly string[] | null>(null);
  protected readonly type = new TypeWords(() => this.entity());
  protected readonly fields = computed(() => (this.dimensions() ?? []).map((name): Pick<FieldSchema, 'name' | 'display_name'> & Partial<FieldSchema> =>
    this.type.fields().get(name) ?? { name, display_name: this.type.label(name) }));

  readonly total = signal<number | null>(null);
  readonly method = signal<'share' | 'last_year'>('share');
  private readonly chosen = signal('');
  readonly dimension = computed(() => this.chosen() || (this.fields().at(0)?.name ?? ''));
  protected readonly field = computed(() => this.fields().find(field => field.name === this.dimension()));
  private readonly described = computed(() => this.type.fields().get(this.dimension()));
  protected readonly link = computed(() => {
    const field = this.described();
    return field?.field_type === 'lookup' ? targetOf(field) : null;
  });
  protected readonly choices = computed(() => {
    const field = this.described();
    if (field?.field_type === 'bool') return ['true', 'false'].map(value => ({ value, label: this.lang.translate(value === 'true' ? 'ui.yes' : 'ui.no') }));
    const options = field ? choicesOf(field, this.lang.current()) : [];
    return options.length ? options : null;
  });
  private readonly written = signal<readonly Share[] | null>(null);
  /** A row for each choice of the field to begin with, as long as there are few. */
  readonly rows = computed<readonly Share[]>(() => {
    const options = this.choices() ?? [];
    return this.written() ?? (options.length && options.length <= LISTED ? options.map(({ value }) => ({ member: value, percent: null })) : [{ member: '', percent: null }]);
  });

  readonly shares = computed(() => sharesBody(this.rows()));
  protected readonly sum = computed(() => this.rows().reduce((all, row) => all + (row.percent ?? 0), 0));
  protected readonly period = computed(() => this.words.period(this.item()));
  private readonly busy = signal(false);
  protected readonly ready = computed(() => !this.busy() && this.total() !== null && !!this.dimension() && (this.method() === 'last_year' || !!this.shares()));

  ngOnInit(): void {
    this.total.set(this.item().target ?? null);
    this.entities.get(METRIC, this.item().metric_id).subscribe({
      next: ({ data }) => {
        this.dimensions.set(String(data['dimension_attributes'] ?? '').split(',').map(name => name.trim()).filter(Boolean));
        this.entity.set(String(data['entity_logicalname'] ?? ''));
      },
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }

  choose(field: string): void {
    this.chosen.set(field);
    this.written.set(null);
  }

  set(at: number, change: Partial<Share>): void {
    this.written.set(this.rows().map((row, i) => (i === at ? { ...row, ...change } : row)));
  }

  add(): void { this.written.set([...this.rows(), { member: '', percent: null }]); }

  remove(at: number): void { this.written.set(this.rows().filter((_, i) => i !== at)); }

  protected number(event: Event): number | null {
    const typed = (event.target as HTMLInputElement).valueAsNumber;
    return Number.isFinite(typed) ? typed : null;
  }

  save(): void {
    const { metric_id, period_start } = this.item();
    const total = this.total();
    if (!this.ready() || total === null || !period_start) return;
    this.busy.set(true);
    this.fault.set('');
    this.metrics.spreadTarget(metric_id, {
      period_start: `${period_start.slice(0, 10)}T00:00:00Z`, total, method: this.method(), dimension_attribute: this.dimension(),
      ...(this.method() === 'share' ? { shares: this.shares() } : {}),
    }).subscribe({
      next: result => this.closed.emit(result),
      error: (e: ApiError) => {
        this.busy.set(false);
        this.fault.set(this.lang.errorText(e));
      },
    });
  }
}
