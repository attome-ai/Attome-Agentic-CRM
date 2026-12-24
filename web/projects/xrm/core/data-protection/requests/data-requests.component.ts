import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, DueDayComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { DataRequestPageComponent } from './data-request-page.component';
import { type DataRequest, DataRequestsService, REQUEST_KINDS } from './data-requests.service';
import { NewRequestComponent } from './new-request.component';
import { RequestWords, waits } from './request-words';

const PAGE = 50;
/** Which requests the list shows; the first unless the address says otherwise. */
const STATES = ['open', 'fulfilled', 'rejected', 'all'] as const;

/** Who asked what about their own data, and until when they must be answered; `?id=` opens one request (docs/personal-data-requests.md). */
@Component({
  selector: 'xrm-data-requests',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataRequestPageComponent, DataTableComponent, DueDayComponent, NewRequestComponent, PageHeaderComponent, TranslatePipe],
  template: `
    @if (id(); as open) {
      <xrm-data-request [id]="open" [isNew]="open === added()" />
    } @else {
      <section class="page-stack">
        <base-page-header [heading]="'dataRequests.title' | translate" [lead]="'dataRequests.lead' | translate">
          @if (!bare()) { <button type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'dataRequests.add' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="data-requests" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                         [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [label]="'dataRequests.title' | translate"
                         [emptyHeading]="(unanswered() ? 'dataRequests.none' : 'dataRequests.noneSuch') | translate" [emptyText]="unanswered() ? ('dataRequests.noneText' | translate) : ''">
          <ng-container tableFilter>
            <div class="seg" role="group" [attr.aria-label]="'dataRequests.state' | translate">
              @for (one of states; track one) {
                <button type="button" [attr.aria-pressed]="shown() === one" [attr.data-state]="one" (click)="narrow({ state: one === states[0] ? null : one })">{{ 'dataRequests.show.' + one | translate }}</button>
              }
            </div>
            <select data-kind [attr.aria-label]="'dataRequests.wants' | translate" (change)="narrow({ kind: $any($event.target).value || null })">
              <option value="" [selected]="!asks()">{{ 'dataRequests.everyKind' | translate }}</option>
              @for (one of kinds; track one) { <option [value]="one" [selected]="one === asks()">{{ words.kind(one) }}</option> }
            </select>
          </ng-container>
          <ng-template [baseCell]="found.value()?.items" column="due_at" let-row><base-due-day [at]="row.due_at" [done]="!isOpen(row)" /></ng-template>
          <button emptyAction type="button" class="btn" [class.btn-primary]="bare()" data-new (click)="adding.set(true)">{{ 'dataRequests.add' | translate }}</button>
        </base-data-table>
        @if (adding()) { <xrm-new-request (saved)="opened($event)" (closed)="adding.set(false)" /> }
      </section>
    }
  `,
})
export class DataRequestsComponent {
  private readonly service = inject(DataRequestsService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly words = inject(RequestWords);

  /** The request that is open. */
  readonly id = input<string>();
  readonly state = input<string>();
  readonly kind = input<string>();

  protected readonly states = STATES;
  protected readonly kinds = REQUEST_KINDS;
  protected readonly size = PAGE;
  protected readonly isOpen = waits;

  protected readonly shown = computed(() => STATES.find(one => one === this.state()) ?? STATES[0]);
  protected readonly asks = computed(() => REQUEST_KINDS.find(one => one === this.kind()) ?? null);
  /** Everybody who waits for an answer, whatever they ask for. */
  protected readonly unanswered = computed(() => this.shown() === 'open' && !this.asks());
  protected readonly page = linkedSignal({ source: () => `${this.shown()} ${this.asks()}`, computation: () => 1 });
  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => (this.id() ? null : { state: this.shown(), kind: this.asks(), page: this.page(), turn: this.turn() }),
    ({ state, kind, page }) => this.service.list(state === 'all' ? null : state, kind, page, PAGE));
  /** Nothing to list: the page's one button stands in the empty table then. */
  protected readonly bare = computed(() => this.found.value()?.total === 0);

  protected readonly adding = signal(false);
  /** The request recorded just now. */
  protected readonly added = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<DataRequest>[]>(() => {
    const { words } = this;
    const columns: DataColumn<DataRequest>[] = [
      { key: 'subject_reference', label: words.say('person'), link: row => `/xrm/admin/data-protection/dsr?id=${row.id}` },
      { key: 'request_type', label: words.say('wants'), value: row => words.kind(row.request_type) },
      { key: 'status', label: words.say('state'), kind: 'status', value: row => words.state(row), tone: row => words.tone(row) },
      { key: 'requested_at', label: words.say('received'), kind: 'day', wideOnly: true },
      { key: 'due_at', label: words.say('dueBy') },
    ];
    if (this.shown() !== 'open') columns.push({ key: 'fulfilled_at', label: words.say('answered'), kind: 'day', wideOnly: true });
    return columns;
  });

  protected narrow(queryParams: { state: string | null } | { kind: string | null }): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  protected opened({ id }: DataRequest): void {
    this.adding.set(false);
    this.added.set(id);
    void this.router.navigate(['/xrm/admin/data-protection/dsr'], { queryParams: { id } });
  }
}
