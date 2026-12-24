import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Announcer, ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MenuComponent, MessageComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { CellText, EmptyStateComponent, ListColumn, ListQuery, LiveBarComponent, answerOf, cardParts, isLate } from '@attome/xrm/core/entity/list';
import { choicesOf } from '@attome/xrm/core/entity/shared';
import type { KanbanViewMetadata } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { Subscription } from 'rxjs';

/** The most cards one board draws. */
export const BOARD_CARDS = 500;

/** One card: the record, and what makes it stand out. */
export interface BoardCard {
  record: EntityRecord;
  /** Days without a move, once they are more than the state allows. */
  stalledDays: number | null;
  /** How often its day was put off. */
  flag: number | null;
}

export interface BoardColumn {
  value: string;
  /** How many cards should stand here at most; a column over it still takes one, and says so. */
  wipLimit: number | null;
  cards: BoardCard[];
  /** The cards' amounts together, one sum per currency. */
  total: string;
  /** The same, weighted by how likely each is. */
  weighted: string;
}

const DAY_MS = 86_400_000;

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Whole days from `value` (a date) to `now`, or `null`. Pure. */
export function daysSince(value: unknown, now: number): number | null {
  if (typeof value !== 'string' || !value) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.floor((now - at) / DAY_MS);
}

/**
 * The records of a list as cards, in one column per state. A card moves by
 * dragging it or from its menu. Which states it may go to is the server's
 * word alone, asked for when a card is picked up, and the server checks the
 * move again when it happens.
 */
@Component({
  selector: 'xrm-kanban-board',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyStateComponent, LiveBarComponent, MenuComponent, MessageComponent, RecordNameComponent, RouterLink, TranslatePipe],
  templateUrl: './kanban-board.component.html',
  styleUrl: './kanban-board.component.css',
})
export class KanbanBoardComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(CellText);
  private readonly announcer = inject(Announcer);

  readonly query = input.required<ListQuery>();
  /** Whether a record can be added; each column then offers it. */
  readonly canAdd = input(false);
  /** Adds a record that starts with these values. */
  readonly add = output<Record<string, string>>();

  protected readonly answer = answerOf(this.query, () => BOARD_CARDS);
  readonly records = this.answer.records;
  protected readonly ids = computed(() => (this.records() ?? []).map(record => record.id));
  protected readonly form = computed(() => entityFormRoute(this.query().entity()));

  private readonly settings = computed(() => (this.query().view()?.view_metadata ?? {}) as Partial<KanbanViewMetadata>);
  private readonly stateField = computed(() => this.settings().state_field ?? '');
  private readonly field = computed(() => this.query().schema()?.fields.find(field => field.name === this.stateField()) ?? null);
  /** A view somebody has not finished: it does not say by what the cards are sorted. */
  protected readonly unfinished = computed(() => !this.stateField());

  /** Cards that were just moved, until the list is read again. */
  private readonly moved = linkedSignal<readonly EntityRecord[] | null, ReadonlyMap<string, string>>({ source: this.records, computation: () => new Map() });

  protected readonly parts = computed(() =>
    cardParts(this.query().shown().filter(column => column.name !== this.stateField() && column.face !== 'person'), this.query().offered(), null));
  protected readonly person = computed(() => this.query().shown().find(column => column.face === 'person') ?? null);

  readonly columns = computed<BoardColumn[]>(() => {
    const { wip_limits, sum_field, weighted_field, state_entered_field, stalled_after_days, flag_field } = this.settings();
    const field = this.field();
    const records = this.records() ?? [];
    const now = Date.now();
    const states = new Map<string, EntityRecord[]>((field ? choicesOf(field, this.lang.current()) : []).map(choice => [choice.value, []]));
    for (const record of records) {
      const state = this.stateOf(record);
      states.set(state, [...states.get(state) ?? [], record]);
    }
    return [...states].map(([value, own]): BoardColumn => ({
      value,
      wipLimit: wip_limits?.[value] ?? null,
      cards: own.map(record => {
        const allowed = stalled_after_days?.[value] ?? null;
        const days = state_entered_field ? daysSince(record.data[state_entered_field], now) : null;
        const flag = flag_field ? asNumber(record.data[flag_field]) : null;
        return {
          record,
          stalledDays: allowed !== null && days !== null && days > allowed ? days : null,
          flag: flag && flag > 0 ? flag : null,
        };
      }),
      total: sum_field ? this.sum(own, sum_field) : '',
      weighted: weighted_field ? this.sum(own, weighted_field) : '',
    }));
  });
  /** How many the list has when that is more than a board draws. */
  protected readonly cut = computed(() => {
    const total = this.query().total() ?? 0;
    return total > BOARD_CARDS ? this.format.number(total) : null;
  });
  protected readonly most = this.format.number(BOARD_CARDS);

  /** The card that was picked up. */
  protected readonly lifted = signal<string | null>(null);
  /** The states it may go to; `null` while the server is asked. */
  readonly allowed = signal<ReadonlySet<string> | null>(null);
  /** What the server said against the last move, and the record it is about. */
  readonly refused = signal<{ text: string; id: string } | null>(null);
  private asking = new Subscription();

  protected says(record: EntityRecord, column: ListColumn | null): string { return column ? this.words.of(record, column) : ''; }

  protected title(record: EntityRecord): string { return this.says(record, this.parts().title) || this.lang.translate('names.unnamed'); }

  protected late(record: EntityRecord, column: ListColumn): boolean { return isLate({ data: { ...record.data, status: this.stateOf(record) } }, column, this.format.today()); }

  /** A state in the reader's words. */
  protected nameOf(value: string): string {
    if (!value) return this.lang.translate('recordList.board.none');
    const column = this.query().offered().find(each => each.name === this.stateField());
    const field = this.field();
    const label = field ? choicesOf(field, this.lang.current()).find(choice => choice.value === value)?.label : null;
    return (column && this.words.of({ id: '', data: { [column.name]: value } } as unknown as EntityRecord, column)) || label || value;
  }

  protected count(cards: number, limit: number | null): string {
    return limit === null ? this.format.number(cards) : `${this.format.number(cards)} / ${this.format.number(limit)}`;
  }

  protected number(value: number): string { return this.format.number(value); }

  isOverWip(column: BoardColumn): boolean { return column.wipLimit !== null && column.cards.length > column.wipLimit; }

  protected addIn(column: BoardColumn): void { this.add.emit({ [this.stateField()]: column.value }); }

  // ── Moving a card ────────────────────────────────────────────────────────

  /** Asks where a card may go, when it is dragged or its menu opens. */
  lift(record: EntityRecord, event?: DragEvent): void {
    event?.dataTransfer?.setData('text/plain', record.id);
    this.refused.set(null);
    this.lifted.set(record.id);
    this.allowed.set(null);
    this.asking.unsubscribe();
    this.asking = this.entities.listTransitions(this.query().entity(), record.id).subscribe({
      next: page => this.allowed.set(new Set(page.items.map(item => item.to_state))),
      // Without an answer the card may go nowhere.
      error: (error: ApiError) => {
        this.allowed.set(new Set());
        this.refuse(error, record.id);
      },
    });
  }

  protected drop(): void {
    this.lifted.set(null);
    this.allowed.set(null);
  }

  isDropTarget(column: Pick<BoardColumn, 'value'>): boolean { return this.lifted() !== null && !!this.allowed()?.has(column.value); }

  protected over(column: BoardColumn, event: DragEvent): void {
    if (this.isDropTarget(column)) event.preventDefault();
  }

  dropOn(column: BoardColumn, event: Event): void {
    event.preventDefault();
    const record = this.records()?.find(each => each.id === this.lifted());
    if (record && this.isDropTarget(column)) this.move(record, column.value);
    this.drop();
  }

  move(record: EntityRecord, state: string): void {
    const { id } = record;
    this.refused.set(null);
    this.moved.update(moved => new Map(moved).set(id, state));
    this.entities.transition(this.query().entity(), id, { to_state: state }).subscribe({
      next: () => {
        this.announcer.announce(this.lang.translate('recordList.board.moved', { name: this.title(record), state: this.nameOf(state) }));
        this.query().again();
      },
      error: (error: ApiError) => {
        this.moved.update(moved => new Map([...moved].filter(([each]) => each !== id)));
        this.refuse(error, id);
      },
    });
  }

  private refuse(error: ApiError, id: string): void { this.refused.set({ text: this.lang.errorText(error), id }); }

  private stateOf(record: EntityRecord): string { return this.moved().get(record.id) ?? String(record.data[this.stateField()] ?? ''); }

  /** Amounts together; those of different currencies stay apart. */
  private sum(records: readonly EntityRecord[], field: string): string {
    const isMoney = this.query().schema()?.fields.find(each => each.name === field)?.field_type !== 'number';
    const sums = new Map<string, number>();
    for (const { data } of records) {
      const amount = asNumber(data[field]);
      if (amount === null) continue;
      const currency = isMoney ? String(data[`${field}_currency`] ?? data['currency'] ?? '') : '';
      sums.set(currency, (sums.get(currency) ?? 0) + amount);
    }
    return [...sums].map(([currency, amount]) => (isMoney ? this.format.moneyShort(amount, currency || null) : this.format.compact(amount))).join(' + ');
  }
}
