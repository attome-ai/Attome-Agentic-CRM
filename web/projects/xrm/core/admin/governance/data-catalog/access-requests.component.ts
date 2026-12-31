import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { CatalogWords, assetLink } from './catalog-words';
import { type CatalogRequest, type CatalogRequestItem, DataCatalogService } from './data-catalog.service';
import { GiveAccessComponent } from './give-access.component';

const PAGE = 50;

/** Who asks for access to data this person looks after, and the answer to them. */
@Component({
  selector: 'xrm-access-requests',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, GiveAccessComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="access-requests" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()"
                     [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [label]="'dataCatalog.tab.requests' | translate"
                     [emptyHeading]="(waiting() ? 'dataCatalog.noneWaiting' : 'dataCatalog.noRequests') | translate" [emptyText]="'dataCatalog.noRequestsText' | translate">
      <div tableFilter class="seg" role="group" [attr.aria-label]="'dataCatalog.tab.requests' | translate">
        @for (one of [true, false]; track one) {
          <button type="button" [attr.aria-pressed]="waiting() === one" [attr.data-waiting]="one" (click)="waiting.set(one)">{{ (one ? 'dataCatalog.waiting' : 'dataCatalog.all') | translate }}</button>
        }
      </div>
      <ng-template [baseCell]="found.value()?.items" column="requester_id" let-row>
        <xrm-record-name [entity]="person" [id]="row.requester_id" avatar />
        @if (row.status === 'pending' && !row.can_grant) { <span class="row-note" data-own>{{ 'dataCatalog.yourOwn' | translate }}</span> }
      </ng-template>
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        @if (row.status === 'pending') {
          @if (row.can_grant) { <button type="button" class="btn btn-sm" [attr.data-give]="row.id" (click)="giving.set(row)">{{ 'dataCatalog.give' | translate }}</button> }
          <button type="button" class="btn-text" [attr.data-refuse]="row.id" [disabled]="busy()" (click)="refuse(row)">{{ 'dataCatalog.refuse' | translate }}</button>
        }
      </ng-template>
    </base-data-table>
    @if (giving(); as request) { <xrm-give-access [request]="request" (given)="given($event)" (closed)="giving.set(null)" /> }
  `,
})
export class AccessRequestsComponent {
  private readonly service = inject(DataCatalogService);
  private readonly dialogs = inject(DialogService);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);
  private readonly words = inject(CatalogWords);

  /** A request was answered. */
  readonly answered = output();

  protected readonly person = PERSON;
  protected readonly size = PAGE;
  /** Only the requests that still wait for an answer. */
  protected readonly waiting = signal(true);
  protected readonly page = linkedSignal({ source: this.waiting, computation: () => 1 });
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ waiting: this.waiting(), page: this.page(), turn: this.turn() }), ({ waiting, page }) => this.service.requests(waiting ? 'pending' : null, page, PAGE));
  protected readonly giving = signal<CatalogRequestItem | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<CatalogRequestItem>[]>(() => {
    const { words } = this;
    const columns: DataColumn<CatalogRequestItem>[] = [
      { key: 'requester_id', label: words.say('who') },
      { key: 'asset', label: words.say('what'), value: row => words.name(row.asset), note: row => (row.asset.parent_ref ? this.types.label(row.asset.parent_ref) : words.say(`kind.${row.asset.kind}`)), link: row => assetLink(row.asset_id) },
      { key: 'reason', label: words.say('reason') },
      { key: 'created_at', label: words.say('askedAt'), kind: 'day' },
    ];
    if (!this.waiting()) columns.push({ key: 'status', label: words.say('answer'), value: row => this.answer(row), note: row => (row.decided_by ? words.people([row.decided_by]) : null) });
    return columns;
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected given({ approval_request_id }: CatalogRequest): void {
    const name = this.nameOf(this.giving()!);
    this.giving.set(null);
    this.settled(approval_request_id ? 'givenLater' : 'given', name);
  }

  protected async refuse(request: CatalogRequestItem): Promise<void> {
    const name = this.nameOf(request);
    if (!await this.dialogs.confirm({
      title: this.words.say('refuseAsk', { name }), message: this.words.say('refuseText'), confirmText: this.words.say('refuse'),
    }) || this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.service.decide(request.id, { grant: false }));
      this.settled('refused', name);
    } catch (error) {
      this.done.set(null);
      this.failed.set(this.words.fault(error, 'answeredAlready'));
      this.reload();
    } finally {
      this.busy.set(false);
    }
  }

  private settled(key: string, name: string): void {
    this.failed.set(null);
    this.done.set(this.words.say(key, { name }));
    this.reload();
    this.answered.emit();
  }

  private nameOf({ requester_id }: CatalogRequestItem): string { return this.names.record(PERSON, requester_id) || this.words.say('somebody'); }
  private answer({ status, approval_request_id }: CatalogRequestItem): string {
    return this.words.say(status === 'granted' && approval_request_id ? 'status.approving' : `status.${status}`);
  }
}
