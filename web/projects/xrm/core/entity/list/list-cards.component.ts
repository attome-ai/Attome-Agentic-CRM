import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import type { EntityRecord } from '@attome/xrm';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { CellText } from './cell-text';
import { ListCellComponent } from './list-cell.component';
import type { ListColumn } from './list-columns';

/** A swipe action (`view_metadata.mobile`, B17-T6). */
export type SwipeAction = 'call' | 'complete' | 'assign' | 'open';

/** A phone list's settings from its view. */
export interface MobileListOptions {
  card_title?: string | null;
  card_lines?: string[];
  swipe_start?: SwipeAction | null;
  swipe_end?: SwipeAction | null;
}

const ACTIONS: readonly SwipeAction[] = ['call', 'complete', 'assign', 'open'];
/** How far a finger must travel, in pixels, for a swipe to count. */
export const SWIPE_DISTANCE = 72;
/** A finger that moved this far no longer taps. */
const TAP = 8;

/** A view's phone settings, or none; anything malformed is dropped. Pure. */
export function mobileOptions(viewMetadata: unknown): MobileListOptions | null {
  const raw = (viewMetadata as { mobile?: unknown } | null | undefined)?.mobile;
  if (!raw || typeof raw !== 'object') return null;
  const settings = raw as Record<string, unknown>;
  const action = (value: unknown): SwipeAction | null =>
    typeof value === 'string' && (ACTIONS as readonly string[]).includes(value) ? (value as SwipeAction) : null;
  return {
    card_title: typeof settings['card_title'] === 'string' ? settings['card_title'] : null,
    card_lines: Array.isArray(settings['card_lines'])
      ? (settings['card_lines'] as unknown[]).filter((line): line is string => typeof line === 'string').slice(0, 3)
      : undefined,
    swipe_start: action(settings['swipe_start']),
    swipe_end: action(settings['swipe_end']),
  };
}

/**
 * Which side a horizontal drag went, in the list's own writing direction:
 * toward the inline end (right in LTR, left in RTL) or the inline start.
 * `null` for a drag too short to count. Pure.
 */
export function swipeSide(dx: number, rtl: boolean): 'start' | 'end' | null {
  if (Math.abs(dx) < SWIPE_DISTANCE) return null;
  const towardRight = dx > 0;
  return towardRight !== rtl ? 'end' : 'start';
}

/** What a card shows, and where. */
export interface CardParts {
  title: ListColumn | null;
  amount: ListColumn | null;
  lines: ListColumn[];
  foot: ListColumn[];
}

const DRAWN = new Set(['picture', 'icon', 'colour']);

/**
 * The name and an amount on top, quieter lines below, and at the foot the
 * state and a day. The view says which columns those are; without its word
 * they are taken from the columns the list shows. Pure.
 */
export function cardParts(shown: readonly ListColumn[], offered: readonly ListColumn[], options: MobileListOptions | null): CardParts {
  const named = (name: string) => offered.find(column => column.name === name);
  const title = named(options?.card_title ?? '') ?? shown.at(0) ?? null;
  const asked = options?.card_lines?.map(named).filter(column => !!column) ?? [];
  const pool = (asked.length ? asked : shown).filter(column => column !== title && !DRAWN.has(column.face));
  const amount = pool.find(column => column.shape.type === 'currency') ?? null;
  const state = pool.find(column => column.face === 'state');
  const day = pool.find(column => column.shape.type === 'date' || column.shape.type === 'date_time');
  const foot = [state, day].filter(column => !!column);
  return { title, amount, foot, lines: pool.filter(column => column !== amount && !foot.includes(column)).slice(0, asked.length ? 3 : 2) };
}

/** A list on a phone: one card per record. A swipe to either side does what the view says; Arabic mirrors it. */
@Component({
  selector: 'xrm-list-cards',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ListCellComponent, RouterLink, TranslatePipe],
  template: `
    @let part = parts();
    <ul data-testid="list-cards">
      @for (record of records(); track record.id) {
        <li data-testid="list-card" [attr.data-record-id]="record.id" [style.transform]="dragging() === record.id ? 'translateX(' + offset() + 'px)' : null"
            (pointerdown)="down($event, record)" (pointermove)="move($event, record)" (pointerup)="up($event, record)" (pointercancel)="cancel()">
          <a draggable="false" [routerLink]="form()" [queryParams]="{ id: record.id }" [style.pointer-events]="moved() && dragging() === record.id ? 'none' : null">
            <span class="head">
              <strong dir="auto">{{ (part.title && says(record, part.title)) || ('names.unnamed' | translate) }}</strong>
              @if (part.amount; as amount) { <strong class="amount">{{ says(record, amount) }}</strong> }
            </span>
            @for (line of part.lines; track line.name) {
              @if (says(record, line); as text) { <span class="line" dir="auto">{{ text }}</span> }
            }
            @if (footOf(record); as columns) {
              <span class="foot">
                @for (column of columns; track column.name) { <xrm-list-cell [entity]="entity()" [record]="record" [column]="column" /> }
              </span>
            }
          </a>
        </li>
      }
    </ul>
  `,
  styles: `
    ul { display: grid; gap: .5rem; margin: 0; padding: 0; list-style: none; touch-action: pan-y; }
    li { border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-bg-alt); }
    a { display: grid; gap: .25rem; min-block-size: 2.75rem; padding: .75rem 1rem; color: var(--color-text-primary); text-decoration: none; }
    .head, .foot { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
    .head > :first-child { min-inline-size: 0; overflow-wrap: anywhere; }
    .amount { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .line { overflow: hidden; color: var(--color-text-secondary); font-size: var(--text-label); text-overflow: ellipsis; white-space: nowrap; }
    .foot { align-items: center; margin-block-start: .25rem; color: var(--color-text-secondary); font-size: var(--text-label); }
  `,
})
export class ListCardsComponent {
  private readonly words = inject(CellText);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string>();
  readonly records = input.required<readonly EntityRecord[]>();
  /** The columns the list shows, in order. */
  readonly columns = input.required<readonly ListColumn[]>();
  /** Every column it has: the view may put one on the card that it does not show in the table. */
  readonly offered = input<readonly ListColumn[] | null>(null);
  readonly options = input<MobileListOptions | null>(null);

  /** A swipe: what it does and to which record. */
  readonly swiped = output<{ action: SwipeAction; record: EntityRecord }>();

  protected readonly parts = computed(() => cardParts(this.columns(), this.offered() ?? this.columns(), this.options()));
  protected readonly form = computed(() => entityFormRoute(this.entity()));

  protected readonly dragging = signal<string | null>(null);
  protected readonly offset = signal(0);
  protected readonly moved = computed(() => Math.abs(this.offset()) > TAP);
  private startX = 0;

  protected says(record: EntityRecord, column: ListColumn): string { return this.words.of(record, column); }

  /** The foot's columns that have something to say, or none. */
  protected footOf(record: EntityRecord): ListColumn[] | null {
    const filled = this.parts().foot.filter(column => this.says(record, column));
    return filled.length ? filled : null;
  }

  protected down(event: PointerEvent, record: EntityRecord): void {
    const { swipe_start, swipe_end } = this.options() ?? {};
    if (!swipe_start && !swipe_end) return;
    this.startX = event.clientX;
    this.dragging.set(record.id);
    this.offset.set(0);
  }

  protected move(event: PointerEvent, record: EntityRecord): void {
    if (this.dragging() === record.id) this.offset.set(event.clientX - this.startX);
  }

  protected up(event: PointerEvent, record: EntityRecord): void {
    if (this.dragging() !== record.id) return;
    const side = swipeSide(event.clientX - this.startX, this.lang.isRtl());
    this.cancel();
    const action = side === 'end' ? this.options()?.swipe_end : side === 'start' ? this.options()?.swipe_start : null;
    if (action) this.swiped.emit({ action, record });
  }

  protected cancel(): void {
    this.dragging.set(null);
    this.offset.set(0);
  }
}
