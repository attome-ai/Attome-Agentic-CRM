import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiComponents, ApiError, DayPipe, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity';
import { type Observable, forkJoin, map, of, switchMap } from 'rxjs';

type SubscriptionAsOf = ApiComponents['schemas']['SubscriptionAsOf'];

/** One segment of a line: what it was from one date to the next. */
export interface TimelineSegment {
  from: string;
  /** Open-ended when absent. */
  to: string | null;
  quantity: number | null;
  unitPrice: number | null;
  kind: string | null;
}

/** One line's row. */
export interface TimelineRow {
  lineId: string;
  label: string;
  segments: TimelineSegment[];
}

/** Where a segment sits on the axis, as percentages of its length. */
export interface Placed {
  start: number;
  width: number;
}

const DAY = 86_400_000;
const day = (iso: string) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');

/** The axis from the first segment's start to the last end (or `asOf`,
 *  whichever is later, plus a day so an open segment shows). Pure. */
export function axis(rows: readonly TimelineRow[], asOf: string): { start: number; end: number } {
  const starts = rows.flatMap(r => r.segments.map(s => day(s.from)));
  const ends = rows.flatMap(r => r.segments.map(s => (s.to ? day(s.to) : day(asOf))));
  const start = Math.min(day(asOf), ...starts);
  const end = Math.max(day(asOf) + DAY, ...ends);
  return { start, end: end > start ? end : start + DAY };
}

/** A segment's place on the axis; an open segment runs to the axis end. Pure. */
export function place(seg: TimelineSegment, start: number, end: number): Placed {
  const span = end - start;
  const from = Math.max(start, day(seg.from));
  const to = Math.min(end, seg.to ? day(seg.to) : end);
  return {
    start: ((from - start) / span) * 100,
    width: Math.max(0.5, ((to - from) / span) * 100),
  };
}

/**
 * A subscription's lines over time (roadmap F3-T14): one row per line, its
 * segments laid on a date axis, and a marker at the chosen date with each
 * line's quantity and price in force that day (from
 * `GET /api/v1/billing/subscriptions/{id}?as_of=`). Positions are custom
 * properties read by logical insets (`inset-inline-start`), so the axis
 * starts on the right in Arabic. Dates follow the
 * user's calendar (Gregorian or Hijri) through the date pipe.
 */
@Component({
  selector: 'xrm-billing-subscription-timeline',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, TranslatePipe],
  template: `
    <section class="st" [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'" aria-labelledby="st-title" data-testid="st">
      <h3 id="st-title">{{ 'billingSubscriptionTimeline.title' | translate }}</h3>
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (rows().length) {
        <div class="st-axis" data-testid="st-axis">
          <span class="st-axis-start" data-testid="st-axis-start">{{ bounds().start | day }}</span>
          <span class="st-axis-end">{{ bounds().end | day }}</span>
        </div>
        @for (r of rows(); track r.lineId) {
          <div class="st-row" data-testid="st-row">
            <span class="st-label">{{ r.label }}</span>
            <div class="st-track">
              @for (s of r.segments; track s.from) {
                <span class="st-seg" [attr.data-kind]="s.kind"
                  [style.--st-start]="place(s).start + '%'" [style.--st-width]="place(s).width + '%'"
                  [attr.title]="(s.from | day)">
                  @if (s.quantity !== null) { <span dir="ltr">{{ s.quantity }}</span> }
                </span>
              }
              <span class="st-now" [style.--st-start]="nowAt() + '%'" aria-hidden="true"></span>
            </div>
            <span class="st-asof">
              @if (current(r.lineId); as c) {
                {{ 'billingSubscriptionTimeline.quantity' | translate }} <span dir="ltr">{{ c.quantity }}</span>
                · {{ 'billingSubscriptionTimeline.price' | translate }} <span dir="ltr">{{ format.price(c.unit_price, currency()) }}</span>
              } @else {
                {{ 'billingSubscriptionTimeline.notInForce' | translate }}
              }
            </span>
          </div>
        }
      } @else if (loaded()) {
        <p class="muted">{{ 'billingSubscriptionTimeline.empty' | translate }}</p>
      }
    </section>
  `,
  styles: [`
    .st { display: flex; flex-direction: column; gap: 8px; }
    .st-axis { display: flex; justify-content: space-between; margin-inline-start: 10rem; color: var(--color-text-secondary); }
    .st-row { display: grid; grid-template-columns: 10rem 1fr 12rem; align-items: center; gap: 8px; }
    .st-track { position: relative; block-size: 1.5rem; background: var(--color-surface-muted); border: 1px solid var(--color-border); }
    .st-seg { position: absolute; inset-block: 0; inset-inline-start: var(--st-start); inline-size: var(--st-width); background: var(--color-accent-soft); border-inline-end: 1px solid var(--color-border); overflow: hidden; font-size: var(--text-note); padding-inline-start: 4px; }
    .st-now { position: absolute; inset-block: 0; inset-inline-start: var(--st-start); inline-size: 2px; background: var(--color-danger); }
    .st-asof, .st-muted { color: var(--color-text-secondary); }
    .st-error { color: var(--color-danger); margin: 0; }
  `],
})
export class SubscriptionTimelineComponent {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  protected readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly subscriptionId = input.required<string>();
  /** The date to show the lines as of (`YYYY-MM-DD`); today when absent. */
  readonly asOf = input<string | null>(null);

  readonly rows = signal<TimelineRow[]>([]);
  readonly asOfLines = signal<SubscriptionAsOf['lines']>([]);
  protected readonly currency = signal<string | null>(null);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);

  readonly day = computed(() => this.asOf() ?? new Date().toISOString().slice(0, 10));
  readonly bounds = computed(() => axis(this.rows(), this.day()));
  readonly nowAt = computed(() => {
    const { start, end } = this.bounds();
    return ((day(this.day()) - start) / (end - start)) * 100;
  });

  constructor() {
    effect(() => {
      const id = this.subscriptionId();
      const asOf = this.day();
      untracked(() => this.load(id, asOf));
    });
  }

  place(seg: TimelineSegment): Placed {
    const { start, end } = this.bounds();
    return place(seg, start, end);
  }

  current(lineId: string) {
    return this.asOfLines().find(l => l.line_id === lineId && l.quantity !== null && l.quantity !== undefined) ?? null;
  }

  private load(id: string, asOf: string): void {
    this.error.set(null);
    this.sdk.get<SubscriptionAsOf>(`/api/v1/billing/subscriptions/${encodeURIComponent(id)}`, { query: { as_of: asOf } }).pipe(
      switchMap(({ subscription, lines }) => (lines.length ? forkJoin(lines.map((line, at) => this.row(line.line_id, at))) : of([])).pipe(map(rows => ({ subscription, lines, rows })))),
    ).subscribe({
      next: ({ subscription, lines, rows }) => {
        const code: unknown = subscription['currency'];
        this.currency.set(typeof code === 'string' ? code : null);
        this.asOfLines.set(lines);
        this.rows.set(rows);
        this.loaded.set(true);
      },
      error: (e: ApiError) => {
        this.loaded.set(true);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  private row(lineId: string, at: number): Observable<TimelineRow> {
    return this.entities.list('subscription_segment', {
      filters: [{ field: 'line_ref', op: 'eq', value: lineId }],
      sorts: [{ field: 'valid_from', dir: 'asc' }],
      limit: 200,
    }).pipe(map(found => ({
      lineId,
      label: `${this.lang.translate('billingSubscriptionTimeline.line')} ${at + 1}`,
      segments: found.data
        .map(one => one.data as Record<string, unknown>)
        .filter(one => typeof one['valid_from'] === 'string')
        .map(one => ({
          from: one['valid_from'] as string,
          to: typeof one['valid_to'] === 'string' ? one['valid_to'] : null,
          quantity: one['quantity'] == null ? null : Number(one['quantity']),
          unitPrice: one['unit_price'] == null ? null : Number(one['unit_price']),
          kind: typeof one['change_kind'] === 'string' ? one['change_kind'] : null,
        })),
    })));
  }
}
