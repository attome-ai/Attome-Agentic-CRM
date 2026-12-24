import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, ScreenService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, PagerComponent } from '@attome/base/ui';
import type { ChoiceOptions, EntityRecord } from '@attome/xrm';
import { EntityRouteRegistry, EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { firstValueFrom } from 'rxjs';
import { CellText } from './cell-text';
import { EditableGridComponent, RowSave } from './editable-grid.component';
import { EmptyStateComponent } from './empty-state.component';
import { ListCardsComponent, SwipeAction, mobileOptions } from './list-cards.component';
import { ListCellComponent } from './list-cell.component';
import { answerOf } from './list-answer';
import { ListColumn, isInactive } from './list-columns';
import type { ListQuery } from './list-query';
import { LiveBarComponent } from './live-bar.component';
import { RecordRemoval } from './record-removal';
import { saveRow } from './save-row';
import { SelectionBarComponent } from './selection-bar.component';

type Chosen = ReadonlyMap<string, EntityRecord>;

const PHONES = ['mobile_phone', 'mobile', 'phone', 'phone_number', 'telephone'];
/** What "finished" is called on one record type and another. */
const FINISHED = ['completed', 'done', 'closed', 'resolved'];

/**
 * The records of a list, a page at a time: a table, on a phone one card per
 * record, or a spreadsheet to change them in. The same table stands on a
 * record type's page and in the tabs of a record.
 */
@Component({
  selector: 'xrm-record-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EditableGridComponent, EmptyStateComponent, ListCardsComponent, ListCellComponent, LiveBarComponent, MenuComponent, MessageComponent,
    NgComponentOutlet, PagerComponent, RouterLink, SelectionBarComponent, TranslatePipe,
  ],
  providers: [RecordRemoval],
  templateUrl: './record-table.component.html',
  styleUrl: './record-table.component.css',
})
export class RecordTableComponent {
  private readonly entities = inject(EntityService);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(CellText);
  private readonly router = inject(Router);
  protected readonly removal = inject(RecordRemoval);
  protected readonly phone = inject(ScreenService).phone;

  readonly query = input.required<ListQuery>();
  readonly pageSize = input(50);
  /** Whether a record can be added here: an empty list then offers it. */
  readonly canAdd = input(false);
  /** Whether the rows are a spreadsheet. */
  readonly editing = model(false);
  readonly add = output<void>();

  protected readonly answer = answerOf(this.query, this.pageSize);
  readonly records = this.answer.records;
  protected readonly ids = computed(() => (this.records() ?? []).map(record => record.id));

  /** What the list is about: with another view, filter or search the ticked records are no longer meant. */
  private readonly listed = computed(() => {
    const query = this.query();
    return JSON.stringify([query.entity(), query.view()?.id, query.filters(), query.asked().search.trim()]);
  });
  /** The ticked records, also those of other pages. */
  readonly chosen = linkedSignal<string, Chosen>({ source: this.listed, computation: () => new Map() });
  /** They as last read. */
  protected readonly chosenRecords = computed(() => {
    const now = new Map((this.records() ?? []).map(record => [record.id, record]));
    return [...this.chosen().values()].map(record => now.get(record.id) ?? record);
  });
  protected readonly wholePage = computed(() => this.ids().length > 0 && this.ids().every(id => this.chosen().has(id)));
  protected readonly somePage = computed(() => !this.wholePage() && this.ids().some(id => this.chosen().has(id)));
  /** Whether ticking leads to anything. */
  protected readonly selectable = computed(() => this.query().returned()?.ofOneType !== false);

  private readonly special = computed(() => this.registry.get(this.query().entity()));
  protected readonly renderers = computed(() => this.special()?.cellRenderers ?? {});
  protected readonly removes = computed(() => !this.special()?.hideDeleteAction && this.can('delete'));
  protected readonly form = computed(() => entityFormRoute(this.query().entity()));
  protected readonly mobile = computed(() => mobileOptions(this.query().view()?.view_metadata));
  protected readonly taking = signal(false);

  constructor() {
    // A page past the last one: records were deleted, or the address is old.
    effect(() => {
      const answer = this.answer.value()?.data;
      const last = Math.max(1, Math.ceil((answer?.total ?? 0) / this.pageSize()));
      if (answer && answer.total !== null && !answer.records.length && answer.page > last) untracked(() => this.query().turnTo(last));
    });
  }

  protected can(action: string): boolean { return actionAllowed(this.query().schema()?.allowed_actions, action); }

  protected isInactive(record: EntityRecord): boolean { return isInactive(record); }

  protected sorted(column: ListColumn): 'ascending' | 'descending' | null {
    const sort = this.query().sort();
    return sort?.field === column.name ? (sort.descending ? 'descending' : 'ascending') : null;
  }

  /** What a row is called, for its tick box and its menu. */
  protected named(record: EntityRecord): string {
    const column = this.query().shown().at(0);
    return (column && this.words.of(record, column)) || this.lang.translate('names.unnamed');
  }

  protected tick(record: EntityRecord): void {
    this.chosen.update(chosen => {
      const next = new Map(chosen);
      if (!next.delete(record.id)) next.set(record.id, record);
      return next;
    });
  }

  protected tickPage(): void {
    const all = this.wholePage();
    this.chosen.update(chosen => {
      const next = new Map(chosen);
      for (const record of this.records() ?? []) {
        if (all) next.delete(record.id);
        else next.set(record.id, record);
      }
      return next;
    });
  }

  protected untick(): void { this.chosen.set(new Map()); }

  /** Takes every record the list shows, whatever page it is on. */
  protected async takeEverything(): Promise<void> {
    if (this.taking()) return;
    this.taking.set(true);
    try {
      const records = await firstValueFrom(this.query().all());
      this.chosen.set(new Map(records.map(record => [record.id, record])));
    } catch (error) {
      this.fail(error);
    } finally {
      this.taking.set(false);
    }
  }

  /** The records changed: nothing is ticked any more, and the list is read again. */
  protected changed(): void {
    this.untick();
    this.query().again();
  }

  protected async remove(record: EntityRecord): Promise<void> {
    if (await this.removal.remove(this.query().entity(), [record.id])) this.changed();
  }

  protected async restore(record: EntityRecord): Promise<void> {
    if (await this.removal.restore(this.query().entity(), [record.id])) this.changed();
  }

  protected async erase(record: EntityRecord): Promise<void> {
    if (await this.removal.removeForGood(this.query().entity(), [record.id])) this.changed();
  }

  protected async undo(): Promise<void> {
    if (await this.removal.undo()) this.query().again();
  }

  /** Opens a copy, which is saved already. */
  protected async copy(record: EntityRecord): Promise<void> {
    try {
      const { id } = await firstValueFrom(this.entities.clone(this.query().entity(), record.id));
      if (id) this.open(id);
      else this.query().again();
    } catch (error) {
      this.fail(error);
    }
  }

  protected saved(outcomes: readonly RowSave[]): void {
    if (outcomes.some(outcome => outcome.ok)) this.query().again();
  }

  protected swipe({ action, record }: { action: SwipeAction; record: EntityRecord }): void {
    if (action === 'call') {
      const phone = PHONES.map(name => record.data[name]).find(value => typeof value === 'string' && value.trim());
      if (typeof phone === 'string') globalThis.location.href = `tel:${phone.replace(/[^\d+]/g, '')}`;
      return;
    }
    const finished = action === 'complete' ? this.finished() : null;
    // Who a record belongs to is changed on the record.
    if (!finished) { this.open(record.id); return; }
    saveRow(this.entities, this.query().entity(), record, { status: finished }).subscribe({
      next: () => this.query().again(),
      error: (error: ApiError) => this.fail(error),
    });
  }

  protected deleted(count: number): string { return this.lang.translate('recordList.delete.done', { count, n: this.format.number(count) }); }

  private finished(): string | null {
    const field = this.query().schema()?.fields.find(each => each.name === 'status');
    const choices = (field?.options as ChoiceOptions | null)?.choices ?? [];
    return FINISHED.find(state => choices.includes(state)) ?? null;
  }

  private open(id: string): void { void this.router.navigate(this.form(), { queryParams: { id } }); }

  private fail(error: unknown): void {
    void this.dialogs.error({ title: this.lang.translate('recordList.failed'), message: this.lang.errorText(error as ApiError) });
  }
}
