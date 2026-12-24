import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { FieldText } from '@attome/xrm/core/entity/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { DashboardService, WidgetCompareResponse, WidgetInputs } from '@attome/xrm/dashboard/data';
import { DashboardWords } from '../words/dashboard-words';
import type { TypeWords } from '../words/type-words';
import { DatePeriod, periodBefore, periodBody } from './periods';

const NO_DAYS: DatePeriod = { from: '', to: '' };

/** Which records came, went or changed between two stretches of time. */
@Component({
  selector: 'xrm-widget-compare',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordNameComponent, TranslatePipe],
  template: `
    <form class="field-stack" (submit)="$event.preventDefault(); run()">
      <div class="form-row-2">
        @for (which of both; track which) {
          <fieldset [attr.data-period]="which">
            <legend>{{ 'dashboard.records.compare.period_' + which | translate }}</legend>
            <div class="form-row-2">
              @for (edge of edges; track edge) {
                <label class="field">
                  <span>{{ 'dashboard.records.compare.' + edge | translate }}</span>
                  <input type="date" [attr.data-edge]="edge" [value]="periods()[which][edge]" (change)="set(which, edge, $any($event.target).value)" />
                </label>
              }
            </div>
          </fieldset>
        }
      </div>
      @if (fault(); as text) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p>
      }
      <div><button type="submit" class="btn" data-testid="compare-run" [disabled]="busy()">{{ 'dashboard.records.compare.run' | translate }}</button></div>
    </form>

    @if (answer(); as found) {
      <p role="status">{{ 'dashboard.records.compare.summary' | translate: { a: format.number(found.in_a), b: format.number(found.in_b) } }}</p>
      @for (part of parts(); track part.name) {
        <section [attr.data-testid]="'compare-' + part.name">
          <h3>{{ 'dashboard.records.compare.' + part.name | translate }} <span class="count">{{ format.number(part.total) }}</span></h3>
          <ul class="row-list">
            @for (id of part.ids; track id) { <li><xrm-record-name [entity]="entity()" [id]="id" link /></li> }
          </ul>
        </section>
      }
      @if (found.next_cursor) {
        <button type="button" class="btn" [disabled]="busy()" (click)="more()">{{ 'dashboard.records.loadMore' | translate }}</button>
      }
      @if (found.changed.length) {
        <section data-testid="compare-changed">
          <h3>{{ 'dashboard.records.compare.changed' | translate: { field: type().label(found.measured_attribute) } }}</h3>
          <ul class="row-list">
            @for (one of found.changed; track one.record_id) {
              <li>
                <xrm-record-name class="row-text" [entity]="entity()" [id]="one.record_id" link />
                <span class="num">{{ said(one.old_value) }} <i class="las la-arrow-right flip-rtl" role="img" [attr.aria-label]="'dashboard.records.compare.became' | translate"></i> {{ said(one.new_value) }}</span>
              </li>
            }
          </ul>
        </section>
      }
    }
  `,
  styles: `
    :host { display: grid; gap: 1rem; }
    h3 { display: flex; align-items: center; gap: .5rem; margin: 0 0 .25rem; font-size: var(--text-section); }
    p { margin: 0; }
    .row-list { border: 1px solid var(--color-border); border-radius: var(--radius-card); }
    .row-list:empty { display: none; }
    .row-list > li { padding-block: .5rem; }
  `,
})
export class WidgetCompareComponent implements OnInit {
  private readonly api = inject(DashboardService);
  private readonly lang = inject(LangService);
  private readonly values = inject(FieldText);
  private readonly words = inject(DashboardWords);
  protected readonly format = inject(LocalFormat);

  readonly dashboardId = input.required<string>();
  readonly widgetId = input.required<string>();
  readonly inputs = input.required<WidgetInputs>();
  readonly entity = input.required<string>();
  readonly type = input.required<TypeWords>();
  /** The stretch of time that was clicked; the one before it is set beside it. */
  readonly clicked = input<DatePeriod | null>(null);
  readonly timeZone = input<string | null>(null);
  /** What the widget's amounts are in, when it is one currency. */
  readonly currency = input<string | null>(null);

  protected readonly both = ['a', 'b'] as const;
  protected readonly edges = ['from', 'to'] as const;
  readonly periods = signal({ a: NO_DAYS, b: NO_DAYS });
  protected readonly busy = signal(false);
  protected readonly fault = signal('');
  readonly answer = signal<WidgetCompareResponse | null>(null);

  protected readonly parts = computed(() => {
    const found = this.answer();
    return found ? [
      { name: 'entered', ids: found.entered, total: found.entered_total },
      { name: 'left', ids: found.left, total: found.left_total },
    ] : [];
  });

  ngOnInit(): void {
    const clicked = this.clicked();
    if (clicked) this.periods.set({ a: periodBefore(clicked), b: clicked });
  }

  set(which: 'a' | 'b', edge: 'from' | 'to', day: string): void {
    this.periods.update(all => ({ ...all, [which]: { ...all[which], [edge]: day } }));
    this.answer.set(null);
  }

  run(): void { this.ask(null); }

  protected more(): void { this.ask(this.answer()); }

  private ask(before: WidgetCompareResponse | null): void {
    const [period_a, period_b] = this.both.map(which => periodBody(this.periods()[which], this.timeZone()));
    if (!period_a || !period_b) return this.fault.set(this.lang.translate('dashboard.records.compare.invalid'));
    this.fault.set('');
    this.busy.set(true);
    this.api.compare(this.dashboardId(), this.widgetId(), {
      ...this.inputs(), period_a, period_b, page_size: 50, after_id: before?.next_cursor ?? undefined,
    }).subscribe({
      next: found => {
        this.busy.set(false);
        this.answer.set(before ? { ...found, entered: [...before.entered, ...found.entered], left: [...before.left, ...found.left], changed: before.changed } : found);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.fault.set(this.lang.errorText(e));
      },
    });
  }

  protected said(value: string | null | undefined): string {
    if (value === null || value === undefined) return '\u2014';
    const name = this.answer()?.measured_attribute;
    const field = this.type().shape(name) ?? { name: name ?? '' };
    // The answer names no currency, and the deployment's own would be a guess.
    return field.type === 'currency' ? this.words.amount(Number(value), this.currency()) : this.values.of(value, field);
  }
}
