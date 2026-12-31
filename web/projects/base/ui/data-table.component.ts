import { NgTemplateOutlet } from '@angular/common';
import {
  booleanAttribute, ChangeDetectionStrategy, Component, computed, contentChild, contentChildren, Directive, effect, inject, input, output, signal,
  TemplateRef, untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { compareText, LangService, LocalFormat, type DateValue } from '@attome/base';
import { AddressPipe } from './address.pipe';
import { MessageComponent } from './message.component';
import { StatusComponent, stateText, statusTone, type Tone } from './status.component';

type Shown = string | number | boolean | null | undefined;

/** One column of a `<base-data-table>`. */
export interface DataColumn<T> {
  /** Its own name; the row's property of the same name is shown unless `value` says otherwise. */
  readonly key: string;
  readonly label: string;
  readonly kind?: 'text' | 'number' | 'money' | 'day' | 'moment' | 'ago' | 'status' | 'code' | 'yes-no';
  /** What the cell shows. */
  readonly value?: (row: T) => Shown;
  /** How it is written where that takes more than the kind, like an amount with a unit of its own; the column is still ordered by `value`. */
  readonly written?: (row: T) => string;
  /** The currency of a `money` cell; without one it is the deployment's own. */
  readonly currency?: (row: T) => string | null | undefined;
  /** A second, quieter line. */
  readonly note?: (row: T) => Shown;
  /** The name it has in code, beside its own. */
  readonly codeName?: (row: T) => Shown;
  /** How many levels under another row this one sits, for rows given in the order of a tree; sorted or searched, they stand side by side. */
  readonly indent?: (row: T) => number;
  /** Where the cell leads; an address may carry a `?…`. */
  readonly link?: (row: T) => string | readonly unknown[] | null | undefined;
  readonly tone?: (row: T) => Tone;
  /** The words for "all of them": a menu above the table then narrows it to one of the column's values. */
  readonly choose?: string;
  /** `false` for a column that has no order. */
  readonly sortable?: boolean;
  /** Left out on a phone, where a row is a small card. */
  readonly wideOnly?: boolean;
}

/** The buttons of a row: `<ng-template [baseRowActions]="rows()" let-row>`. */
@Directive({ selector: 'ng-template[baseRowActions]', standalone: true })
export class RowActionsDirective<T> {
  readonly baseRowActions = input.required<readonly T[] | null | undefined>();
  readonly template = inject<TemplateRef<{ $implicit: T }>>(TemplateRef);
  static ngTemplateContextGuard<T>(_dir: RowActionsDirective<T>, _ctx: unknown): _ctx is { $implicit: T } { return true; }
}

/** One column's cell drawn by the page: `<ng-template [baseCell]="rows()" column="name" let-row>`. */
@Directive({ selector: 'ng-template[baseCell]', standalone: true })
export class CellDirective<T> {
  readonly baseCell = input.required<readonly T[] | null | undefined>();
  readonly column = input.required<string>();
  readonly template = inject<TemplateRef<{ $implicit: T }>>(TemplateRef);
  static ngTemplateContextGuard<T>(_dir: CellDirective<T>, _ctx: unknown): _ctx is { $implicit: T } { return true; }
}

/** "1–50 of 321" with the two buttons beside it. Pages count from one. */
@Component({
  selector: 'base-pager',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="pager" [attr.aria-label]="lang.translate('ui.pages')">
      <span data-testid="pager-range">{{ range() }}</span>
      <button type="button" class="icon-btn" [disabled]="page() <= 1" [attr.aria-label]="lang.translate('ui.previousPage')"
              data-testid="pager-previous" (click)="pageChange.emit(page() - 1)"><i class="las la-angle-left flip-rtl" aria-hidden="true"></i></button>
      <button type="button" class="icon-btn" [disabled]="page() >= last()" [attr.aria-label]="lang.translate('ui.nextPage')"
              data-testid="pager-next" (click)="pageChange.emit(page() + 1)"><i class="las la-angle-right flip-rtl" aria-hidden="true"></i></button>
    </nav>
  `,
})
export class PagerComponent {
  readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  readonly page = input.required<number>();
  readonly pageSize = input.required<number>();
  readonly total = input.required<number>();
  /** The total is near the truth, not exact. */
  readonly about = input(false, { transform: booleanAttribute });
  readonly pageChange = output<number>();

  readonly last = computed(() => Math.max(1, Math.ceil(this.total() / this.pageSize())));
  readonly range = computed(() => {
    const from = this.total() ? (this.page() - 1) * this.pageSize() + 1 : 0;
    const to = Math.min(this.total(), this.page() * this.pageSize());
    return this.lang.translate(this.about() ? 'ui.rangeAbout' : 'ui.range', {
      from: this.format.number(from), to: this.format.number(to), total: this.format.number(this.total()),
    });
  });
}

/**
 * A table of rows the page already holds: sorting by any heading, a search
 * over what is shown, 50 rows at a time, a row's buttons at its end, and on
 * a phone one small card per row. It says itself when it is loading, empty,
 * found nothing or failed. A page's own filter stands beside the search box
 * when it is marked `tableFilter`.
 *
 * With `total` the rows are one page the server cut: then only the page turns,
 * and sorting and searching are the server's.
 */
@Component({
  selector: 'base-data-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, MessageComponent, NgTemplateOutlet, PagerComponent, RouterLink, StatusComponent],
  host: { class: 'data-table-host' },
  template: `
    <div class="filter-bar">
      @if (searchable() && total() === null && ((rows()?.length ?? 0) > searchFrom() || query())) {
        <input type="search" class="search" [value]="query()" [placeholder]="searchLabel() || lang.translate('ui.search')"
               [attr.aria-label]="searchLabel() || lang.translate('ui.search')" data-testid="table-search" (input)="find($event)" />
      }
      @for (one of choices(); track one.column.key) {
        <select [attr.aria-label]="one.column.label" [attr.data-choose]="one.column.key" (change)="narrow(one.column.key, $event)">
          <option value="" [selected]="!narrowed()[one.column.key]">{{ one.column.choose }}</option>
          @for (word of one.words; track word) { <option [value]="word" [selected]="word === narrowed()[one.column.key]">{{ word }}</option> }
        </select>
      }
      <ng-content select="[tableFilter]" />
    </div>

    @if (error(); as message) {
      <div class="table-wrap"><base-message kind="error" [text]="message" (retry)="retry.emit()" /></div>
    } @else if (loading() || !rows() || rows() === left()) {
      <div class="table-wrap"><base-message kind="loading" [rows]="6" /></div>
    } @else if (!rows()!.length) {
      <div class="table-wrap"><base-message kind="empty" [heading]="emptyHeading()" [text]="emptyText()"><ng-content select="[emptyAction]" /></base-message></div>
    } @else if (!found().length) {
      <div class="table-wrap">
        <base-message kind="empty" icon="las la-search" [heading]="lang.translate('ui.nothingFound')">
          <button type="button" class="btn" (click)="clear()">{{ lang.translate('ui.clearSearch') }}</button>
        </base-message>
      </div>
    } @else {
      <div class="table-wrap">
        <table class="data-table cards-on-phone" [attr.aria-label]="label()" [attr.data-testid]="testId() || null">
          <thead>
            <tr>
              @for (column of columns(); track column.key) {
                <th scope="col" [class.num]="isAmount(column)" [attr.aria-sort]="sortOf(column.key)">
                  @if (column.sortable === false || total() !== null) { {{ column.label }} } @else {
                    <button type="button" class="sort" (click)="sortBy(column.key)">
                      {{ column.label }}
                      <i [class]="sortKey() !== column.key ? 'las la-sort' : descending() ? 'las la-sort-down' : 'las la-sort-up'" aria-hidden="true"></i>
                    </button>
                  }
                </th>
              }
              @if (rowActions()) { <th scope="col"><span class="visually-hidden">{{ lang.translate('ui.actions') }}</span></th> }
            </tr>
          </thead>
          <tbody>
            @for (row of shown(); track keyOf(row)) {
              <tr [class.editing]="selected() !== null && keyOf(row) === selected()">
                @for (column of columns(); track column.key) {
                  <td [class.num]="isAmount(column)" [class.cell-mono]="column.kind === 'code'" [class.wide-only]="column.wideOnly"
                      [attr.data-label]="column.label">
                    @if (cellOf(column.key); as cell) {
                      <ng-container [ngTemplateOutlet]="cell" [ngTemplateOutletContext]="{ $implicit: row }" />
                    } @else {
                      <span class="cell-body" [class.named]="column.codeName" [style.padding-inline-start.rem]="indentOf(column, row)">
                        @if (column.link?.(row); as link) {
                          <a class="cell-link" [routerLink]="$any(link | address)" dir="auto">{{ text(column, row) }}</a>
                        } @else if (column.kind === 'status') {
                          @if (text(column, row); as word) { <base-status [label]="word" [tone]="toneOf(column, row)" /> } @else { — }
                        } @else {
                          <span dir="auto">{{ text(column, row) || '—' }}</span>
                        }
                        @if (column.codeName?.(row); as name) { <code class="cell-muted">{{ name }}</code> }
                        @if (column.note?.(row); as note) { <span class="cell-muted" dir="auto">{{ note }}</span> }
                      </span>
                    }
                  </td>
                }
                @if (rowActions(); as actions) {
                  <td class="actions"><ng-container [ngTemplateOutlet]="actions.template" [ngTemplateOutletContext]="{ $implicit: row }" /></td>
                }
              </tr>
            }
          </tbody>
        </table>
        @if (total() ?? found().length; as count) {
          @if (count > pageSize()) {
            <base-pager [page]="total() === null ? page() : at()" [pageSize]="pageSize()" [total]="count" (pageChange)="turn($event)" />
          }
        }
      </div>
    }
  `,
})
export class DataTableComponent<T extends object> {
  readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** What the table lists, for a screen reader. */
  readonly label = input.required<string>();
  readonly columns = input.required<readonly DataColumn<T>[]>();
  /** `null` while they are still being fetched. */
  readonly rows = input.required<readonly T[] | null | undefined>();
  /** The property that tells rows apart. */
  readonly rowKey = input<string>('id');
  readonly loading = input(false);
  readonly error = input<string | null | undefined>('');
  readonly emptyHeading = input('');
  readonly emptyText = input('');
  readonly searchable = input(true);
  readonly searchLabel = input('');
  /** The search box shows from this many rows on. */
  readonly searchFrom = input(8);
  readonly pageSize = input(50);
  /** The key of the row that is open beside the table. */
  readonly selected = input<unknown>(null);
  /** The column it starts sorted by; a leading minus means largest first. */
  readonly sort = input('');
  readonly testId = input('');
  /** How many rows there are in all, when the server cuts them into pages. */
  readonly total = input<number | null>(null);
  /** The page `rows` is, counted from one; only with `total`. */
  readonly at = input(1);
  readonly retry = output<void>();
  /** The page to fetch; only with `total`. */
  readonly turned = output<number>();

  protected readonly rowActions = contentChild<RowActionsDirective<T>>(RowActionsDirective);
  private readonly cells = contentChildren<CellDirective<T>>(CellDirective);

  readonly query = signal('');
  private readonly turnedTo = signal(1);
  /** The page that is shown: the one somebody turned to, as long as there are rows for it. */
  readonly page = computed(() => Math.min(this.turnedTo(), pagesFor(this.found().length, this.pageSize())));
  /** The rows of a page behind the last one, which was left again; they stand here until those of the page before it come. */
  protected readonly left = signal<readonly T[] | null>(null);
  private readonly chosen = signal<{ key: string; descending: boolean } | null>(null);
  readonly sortKey = computed(() => this.chosen()?.key ?? this.sort().replace(/^-/, ''));
  readonly descending = computed(() => this.chosen()?.descending ?? this.sort().startsWith('-'));
  /** Column by column, the one value its rows must show. */
  readonly narrowed = signal<Readonly<Record<string, string>>>({});
  readonly choices = computed(() => {
    const rows = this.rows() ?? [];
    if (this.total() !== null || rows.length <= this.searchFrom()) return [];
    const locale = this.lang.intlLocale();
    return this.columns().filter(column => column.choose).map(column => ({
      // The word that was chosen stays, also when the last row with it is gone.
      column, words: [...new Set([...rows.map(row => this.text(column, row)), this.narrowed()[column.key] ?? ''])].filter(Boolean).sort((a, b) => compareText(a, b, locale)),
    })).filter(one => one.words.length > 1);
  });

  readonly found = computed(() => {
    const words = fold(this.query()).split(/\s+/).filter(Boolean);
    const only = this.choices().map(one => ({ column: one.column, word: this.narrowed()[one.column.key] })).filter(one => one.word);
    const rows = (this.rows() ?? []).filter(row => only.every(one => this.text(one.column, row) === one.word));
    const kept = !words.length ? [...rows] : rows.filter(row => {
      const all = fold(this.columns().map(c => `${this.text(c, row)} ${c.note?.(row) ?? ''} ${c.codeName?.(row) ?? ''}`).join(' '));
      return words.every(word => all.includes(word));
    });
    const column = this.columns().find(c => c.key === this.sortKey());
    if (!column) return kept;
    const turn = this.descending() ? -1 : 1;
    const locale = this.lang.intlLocale();
    const first = this.columns()[0];
    return kept.sort((a, b) => this.compare(column, a, b, locale, turn) || this.compare(first, a, b, locale));
  });
  readonly shown = computed(() => this.total() !== null ? this.rows() ?? []
    : this.found().slice((this.page() - 1) * this.pageSize(), this.page() * this.pageSize()));

  constructor() {
    // The last row of the last page is gone, or the address is old.
    effect(() => {
      const [rows, total, at] = [this.rows(), this.total(), this.at()];
      if (total === null || !rows || rows.length || at <= 1) return;
      untracked(() => {
        if (rows === this.left()) return;
        this.left.set(rows);
        this.turned.emit(Math.min(at - 1, pagesFor(total, this.pageSize())));
      });
    });
  }

  keyOf(row: T): unknown {
    return (row as Record<string, unknown>)[this.rowKey()] ?? row;
  }

  find(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.turnedTo.set(1);
  }

  narrow(key: string, event: Event): void {
    const word = (event.target as HTMLSelectElement).value;
    this.narrowed.update(all => ({ ...all, [key]: word }));
    this.turnedTo.set(1);
  }

  clear(): void {
    this.query.set('');
    this.narrowed.set({});
    this.turnedTo.set(1);
  }

  turn(page: number): void {
    if (this.total() === null) this.turnedTo.set(page);
    else this.turned.emit(page);
  }

  sortBy(key: string): void {
    this.chosen.set({ key, descending: this.sortKey() === key ? !this.descending() : false });
    this.turnedTo.set(1);
  }

  sortOf(key: string): string | null {
    return this.sortKey() !== key ? null : this.descending() ? 'descending' : 'ascending';
  }

  cellOf(key: string): TemplateRef<{ $implicit: T }> | null {
    return this.cells().find(c => c.column() === key)?.template ?? null;
  }

  indentOf(column: DataColumn<T>, row: T): number | null {
    return column.indent && !this.sortKey() && !this.query() ? column.indent(row) * 1.25 || null : null;
  }

  isAmount(column: DataColumn<T>): boolean {
    return column.kind === 'number' || column.kind === 'money';
  }

  toneOf(column: DataColumn<T>, row: T): Tone {
    return column.tone ? column.tone(row) : statusTone(String(this.raw(column, row) ?? ''));
  }

  text(column: DataColumn<T>, row: T): string {
    const value = this.raw(column, row);
    if (value === null || value === undefined || value === '') return '';
    if (column.written) return column.written(row);
    switch (column.kind) {
      case 'day': return this.format.day(value as DateValue);
      case 'moment': return this.format.moment(value as DateValue);
      case 'ago': return this.format.ago(value as DateValue);
      case 'number': return typeof value === 'number' ? this.format.number(value) : String(value);
      case 'money': return this.format.money(value as number | string, column.currency?.(row), true);
      case 'status': return stateText(this.lang, String(value));
      case 'yes-no': return this.lang.translate(value ? 'ui.yes' : 'ui.no');
      default: return typeof value === 'object' ? '' : String(value);
    }
  }

  private raw(column: DataColumn<T>, row: T): Shown {
    return column.value ? column.value(row) : (row as Record<string, Shown>)[column.key];
  }

  /** Which of two rows stands first; `turn` is -1 for the largest first. One without a value stands last either way. */
  private compare(column: DataColumn<T>, a: T, b: T, locale: string, turn = 1): number {
    const [x, y] = [this.raw(column, a), this.raw(column, b)];
    const none = (value: Shown) => value === null || value === undefined || value === '';
    if (none(x) || none(y)) return Number(none(x)) - Number(none(y));
    if (this.isAmount(column) || (typeof x === 'number' && typeof y === 'number')) return turn * (Number(x) - Number(y));
    if (column.kind === 'day' || column.kind === 'moment' || column.kind === 'ago') return turn * (Date.parse(String(x)) - Date.parse(String(y)));
    return turn * compareText(String(x), String(y), locale);
  }
}

/** How many pages so many rows fill; an empty list has one too. */
function pagesFor(rows: number, pageSize: number): number { return Math.max(1, Math.ceil(rows / pageSize)); }

/** Letters as they are typed: no case, no accents. */
function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}
