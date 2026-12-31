import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import {
  CellDirective, type DataColumn, DataTableComponent, MenuComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork,
} from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

/** `recycle_bin::DeletedRecord`. */
export interface DeletedRecord {
  id: string;
  label: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  reason: string | null;
  operation_id: string | null;
  operation_kind: string | null;
}

/** `recycle_bin::BinItem`. */
export interface BinItem {
  entity: string;
  id: string;
}

/** `recycle_bin::BinRestoreFailure`. */
export interface BinRestoreFailure extends BinItem {
  /** `not_found`, `forbidden`, `conflict`, `invalid` or `failed`. */
  code: string;
  /** The rule that refused it, in the reader's language. */
  message?: string;
  /** For `invalid`: the deleted record it points at. */
  parent?: BinItem;
}

/** `recycle_bin::BinRestoreResult`. */
export interface BinRestoreResult {
  restored: number;
  failed: BinRestoreFailure[];
}

/** A record that stayed in the bin, in words. */
interface Stayed { failure: BinRestoreFailure; name: string; why: string }

const EACH = 50;
/** What a record can stay in the bin for, and what can have deleted one: those with words of their own. */
const CODES: readonly string[] = ['not_found', 'forbidden', 'conflict', 'invalid'];
const KINDS: readonly string[] = ['request', 'agent', 'flow', 'bulk', 'import', 'merge', 'portal', 'migration'];

/** The deleted records of one type: who deleted them, when and why, and the way back for one, several, or all that went together. */
@Component({
  selector: 'xrm-recycle-bin',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'recycleBin.title' | translate" [lead]="'recycleBin.lead' | translate" [crumb]="listName()" [crumbLink]="'/xrm/entity/' + entity() + '/list'" />
      <base-outcome [work]="work" />
      @if (stayed().length) {
        <section class="card" data-testid="bin-stayed">
          <h2>{{ count('stayed', stayed().length) }}</h2>
          <ul class="row-list">
            @for (one of stayed(); track one.failure.entity + one.failure.id) {
              <li [attr.data-stayed]="one.failure.id">
                <span class="row-text"><span dir="auto">{{ one.name }}</span><span class="row-note">{{ one.why }}</span></span>
                @if (one.failure.parent; as parent) {
                  <button type="button" class="btn btn-sm" [attr.data-both]="one.failure.id" [disabled]="work.busy()" (click)="restore([parent, one.failure])">{{ 'recycleBin.both' | translate }}</button>
                }
              </li>
            }
          </ul>
        </section>
      }
      <base-data-table testId="bin" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="each" (turned)="page.set($event)"
                       [error]="found.error()" (retry)="reload()" [label]="'recycleBin.title' | translate"
                       [emptyHeading]="'recycleBin.empty' | translate" [emptyText]="'recycleBin.emptyText' | translate">
        <ng-template [baseCell]="found.value()?.items" column="pick" let-row>
          <input type="checkbox" [attr.data-pick]="row.id" [attr.aria-label]="'recycleBin.pick' | translate: { name: nameOf(row) }" [checked]="picked().includes(row.id)" (change)="toggle(row.id)" />
        </ng-template>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          @if (mayRestore()) {
            <button type="button" class="btn btn-sm" [attr.data-restore]="row.id" [disabled]="work.busy()" (click)="restore([{ entity: entity(), id: row.id }])">{{ 'recycleBin.restore' | translate }}</button>
            @if (row.operation_id) {
              <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
                <button type="button" role="menuitem" [attr.data-together]="row.id" [disabled]="work.busy()" (click)="restoreTogether(row.operation_id)">{{ 'recycleBin.together' | translate }}</button>
              </base-menu>
            }
          }
        </ng-template>
      </base-data-table>
      @if (picked().length) {
        <div class="select-bar" role="group" data-testid="bin-bar" [attr.aria-label]="count('picked', picked().length)">
          <span class="chosen"><strong role="status">{{ count('picked', picked().length) }}</strong>&ngsp;<button type="button" class="btn-link" data-none (click)="picked.set([])">{{ 'recycleBin.pickNone' | translate }}</button></span>
          <button type="button" class="btn btn-primary" data-restore-picked [disabled]="work.busy()" (click)="restorePicked()">{{ 'recycleBin.restore' | translate }}</button>
        </div>
      }
    </section>
  `,
})
export class RecycleBinComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);

  /** The record type, from the address. */
  readonly entity = input.required<string>();

  protected readonly each = EACH;
  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.reload());
  protected readonly page = linkedSignal<string, number>({ source: () => this.entity(), computation: () => 1 });
  private readonly schema = answerTo(() => this.entity(), entity => this.entities.getSchema(entity));
  protected readonly found = answerTo(
    () => ({ entity: this.entity(), page: this.page(), turn: this.turn() }),
    ({ entity, page }) => this.sdk.get<{ items: DeletedRecord[]; total: number }>(`/api/v1/${encodeURIComponent(entity)}/deleted`, { query: { page, page_size: EACH } }),
  );
  /** The ticked rows, for as long as these rows are the ones shown. */
  protected readonly picked = linkedSignal<unknown, readonly string[]>({ source: () => this.found.value(), computation: () => [] });
  /** What the last restore left behind. */
  private readonly failures = linkedSignal<string, readonly BinRestoreFailure[]>({ source: () => this.entity(), computation: () => [] });

  protected readonly listName = computed(() => this.menu.listName(this.entity()) ?? this.schema.value()?.plural_name ?? this.names.type(this.entity())?.name);
  protected readonly mayRestore = computed(() => !!this.schema.value() && actionAllowed(this.schema.value()?.allowed_actions, 'update'));
  protected readonly stayed = computed<Stayed[]>(() => this.failures().map(failure => ({
    failure,
    name: this.found.value()?.items.find(({ id }) => id === failure.id)?.label || this.names.record(failure.entity, failure.id) || this.names.type(failure.entity)?.name || '',
    why: failure.parent
      ? this.lang.translate('recycleBin.why.parent', { type: this.names.type(failure.parent.entity)?.name ?? '' })
      : failure.message || this.say(`why.${CODES.includes(failure.code) ? failure.code : 'failed'}`),
  })));

  protected readonly columns = computed<DataColumn<DeletedRecord>[]>(() => [
    ...(this.mayRestore() ? [{ key: 'pick', label: this.say('choose'), sortable: false }] : []),
    { key: 'label', label: this.say('record'), value: row => this.nameOf(row), sortable: false },
    { key: 'deleted_at', label: this.say('deleted'), kind: 'moment', note: ({ deleted_by: by }) => by && this.names.record(PERSON, by), sortable: false },
    { key: 'reason', label: this.say('reason'), sortable: false },
    { key: 'how', label: this.say('how'), value: ({ operation_kind: kind }) => (kind && KINDS.includes(kind) ? this.say(`kind.${kind}`) : null), sortable: false, wideOnly: true },
  ]);

  protected nameOf(row: DeletedRecord): string { return row.label || this.lang.translate('names.unnamed'); }
  protected count(key: string, count: number): string { return this.lang.translate(`recycleBin.${key}`, { count, n: this.format.number(count) }); }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected toggle(id: string): void { this.picked.update(all => (all.includes(id) ? all.filter(one => one !== id) : [...all, id])); }

  protected restorePicked(): void {
    const entity = this.entity();
    this.restore(this.picked().map(id => ({ entity, id })));
  }

  /** In this order: what a record belongs to goes before the record. */
  protected restore(items: readonly BinItem[]): void {
    void this.run(this.sdk.post<BinRestoreResult>('/api/v1/bin/restore', { body: { items: items.map(({ entity, id }) => ({ entity, id })) } }));
  }

  /** Everything deleted in the same go, of whatever type. */
  protected restoreTogether(operation: string): void {
    void this.run(this.sdk.post<BinRestoreResult>(`/api/v1/bin/operations/${encodeURIComponent(operation)}/restore`, { body: {} }));
  }

  private async run(what: Observable<BinRestoreResult>): Promise<void> {
    this.failures.set([]);
    const done = await this.work.run(what, ({ restored }) => (restored ? this.count('restored', restored) : ''));
    this.failures.set(done?.answer.failed ?? []);
  }

  private say(key: string): string { return this.lang.translate(`recycleBin.${key}`); }
}
