import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, linkedSignal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PagerComponent } from '@attome/base/ui';
import type { EntityRecord, FieldSchema } from '@attome/xrm';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { FieldValueComponent } from '@attome/xrm/core/entity/fields';
import {
  CellText, EmptyStateComponent, ListCellComponent, ListColumn, ListQuery, LiveBarComponent, answerOf, cardParts,
} from '@attome/xrm/core/entity/list';
import { answerTo } from '@attome/xrm/core/query/data';

/** Records on one page of the split view. */
export const SPLIT_PAGE_SIZE = 50;

/** The index the arrow keys move to, kept inside the list. Pure. */
export function nextIndex(current: number, key: string, count: number): number {
  if (count === 0) return -1;
  if (key === 'ArrowDown') return Math.min(current + 1, count - 1);
  if (key === 'ArrowUp') return Math.max(current - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return current;
}

const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && !value.length);

/**
 * The records of a list on one side and the chosen one on the other, so that
 * somebody can go through them without leaving the page. The arrow keys move
 * from one to the next, and Enter opens it.
 */
@Component({
  selector: 'xrm-split-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyStateComponent, FieldValueComponent, ListCellComponent, LiveBarComponent, MessageComponent, PagerComponent, RouterLink, TranslatePipe],
  template: `
    @let rows = records();
    @if (answer.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="query().again()" /></div>
    } @else if (!rows) {
      <div class="card"><base-message kind="loading" [rows]="8" /></div>
    } @else if (!rows.length) {
      <div class="card" data-testid="split-empty"><xrm-empty-state [reason]="query().narrowed() ? 'filtered' : 'none'" (clearFilters)="query().clear()" /></div>
    } @else {
      <div class="panes" [class.waiting]="answer.slow()">
        <div>
          <div class="pane-body">
            <ul class="pick-list" data-testid="split-list">
              @for (record of rows; track record.id; let i = $index) {
                <li>
                  <button type="button" [attr.aria-current]="i === index() ? 'true' : null" [tabindex]="i === index() ? 0 : -1" [attr.data-record-id]="record.id"
                          (click)="index.set(i)" (dblclick)="open()" (keydown)="onKey($event)">
                    <strong dir="auto">{{ title(record) }}</strong>
                    @if (second(record); as text) { <span class="row-note" dir="auto">{{ text }}</span> }
                  </button>
                </li>
              }
            </ul>
          </div>
          @if ((query().total() ?? 0) > size) {
            <base-pager [page]="query().asked().page" [pageSize]="size" [total]="query().total() ?? 0" [about]="query().about()" (pageChange)="query().turnTo($event)" />
          }
        </div>
        @if (selected(); as record) {
          <section data-testid="split-record" [attr.aria-label]="title(record)">
            <div class="pane-head">
              <h2 dir="auto">{{ title(record) }}</h2>
              <a class="btn" data-testid="split-open" [routerLink]="form()" [queryParams]="{ id: record.id }">{{ 'recordList.row.open' | translate }}</a>
            </div>
            <div class="pane-body pane-pad">
              <dl class="facts">
                @for (column of columns(); track column.name) {
                  <dt dir="auto">{{ column.label }}</dt>
                  <dd><xrm-list-cell [entity]="query().entity()" [record]="record" [column]="column" /></dd>
                }
                @for (field of others(); track field.name) {
                  <dt dir="auto">{{ field.display_name }}</dt>
                  <dd><xrm-field-value [field]="field" [value]="data()[field.name]" [row]="data()" [entityName]="query().entity()" [recordId]="record.id" /></dd>
                }
              </dl>
            </div>
          </section>
        }
      </div>
      <xrm-live-bar [query]="query()" [shown]="ids()" />
    }
  `,
  styles: `
    :host { display: flex; flex: 1; flex-direction: column; gap: .75rem; min-block-size: 0; }
    .panes { flex: 1; min-block-size: 24rem; }
    .pane-pad { padding: 1rem; }
    .waiting { opacity: .6; }
  `,
})
export class SplitViewComponent {
  private readonly entities = inject(EntityService);
  private readonly words = inject(CellText);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly query = input.required<ListQuery>();

  protected readonly size = SPLIT_PAGE_SIZE;
  protected readonly answer = answerOf(this.query, () => SPLIT_PAGE_SIZE);
  readonly records = this.answer.records;
  protected readonly ids = computed(() => (this.records() ?? []).map(record => record.id));

  /** The chosen record. It stays chosen when the list is read again and still has it. */
  readonly index = linkedSignal<readonly EntityRecord[] | null, number>({
    source: this.records,
    computation: (records, before) => {
      const id = before?.source?.[before.value]?.id;
      return Math.max(0, records?.findIndex(record => record.id === id) ?? 0);
    },
  });
  readonly selected = computed(() => this.records()?.[this.index()] ?? null);
  protected readonly form = computed(() => entityFormRoute(this.query().entity()));

  private readonly parts = computed(() => cardParts(this.query().shown(), this.query().offered(), null));
  protected readonly columns = computed(() => this.query().shown().filter(column => column !== this.parts().title));

  /** The rest of the record, which the list does not carry. Until it is there, the list's own columns show. */
  private readonly whole = answerTo(
    () => { const record = this.selected(); return record && { entity: this.query().entity(), id: record.id }; },
    ({ entity, id }) => this.entities.get(entity, id),
  );
  protected readonly data = computed<Record<string, unknown>>(() => {
    const whole = this.whole.value();
    return whole && whole.id === this.selected()?.id ? whole.data as Record<string, unknown> : {};
  });
  protected readonly others = computed<FieldSchema[]>(() => {
    const listed = new Set(this.query().shown().map(column => column.name));
    const data = this.data();
    return (this.query().schema()?.fields ?? []).filter(field => !listed.has(field.name) && field.field_type !== 'json' && filled(data[field.name]));
  });

  protected title(record: EntityRecord): string { return this.says(record, this.parts().title) || this.lang.translate('names.unnamed'); }

  /** A quieter second line: whom it is for, and how much. */
  protected second(record: EntityRecord): string {
    const { lines, amount } = this.parts();
    return [lines.at(0), amount].map(column => this.says(record, column)).filter(Boolean).join(' · ');
  }

  protected open(): void {
    const id = this.selected()?.id;
    if (id) void this.router.navigate(this.form(), { queryParams: { id } });
  }

  onKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.open();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    this.index.set(Math.max(0, nextIndex(this.index(), event.key, this.records()?.length ?? 0)));
    this.host.nativeElement.querySelectorAll<HTMLElement>('.pick-list button')[this.index()]?.focus();
  }

  private says(record: EntityRecord, column: ListColumn | null | undefined): string { return column ? this.words.of(record, column) : ''; }
}
