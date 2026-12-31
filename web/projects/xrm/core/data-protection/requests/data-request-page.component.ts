import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, DueDayComponent, MessageComponent, PageHeaderComponent, RowActionsDirective, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { type Observable, firstValueFrom } from 'rxjs';

import { CloseRequestComponent } from './close-request.component';
import { type DataRequestPage, type DataScope, DataRequestsService, type RequestOutcome, type SubjectPlace } from './data-requests.service';
import { RequestPlacesComponent } from './request-places.component';
import { RequestWords, waits } from './request-words';

/** One person's request about their data: where the data is, the answer, and what was done. */
@Component({
  selector: 'xrm-data-request',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CloseRequestComponent, DataTableComponent, DueDayComponent, MessageComponent, PageHeaderComponent, RecordNameComponent, RequestPlacesComponent, RouterLink, RowActionsDirective,
    StatusComponent, TranslatePipe,
  ],
  host: { class: 'page-stack' },
  template: `
    @if (request(); as asked) {
      <base-page-header [heading]="asked.subject_reference" [lead]="words.say('ask.' + asked.request_type)" [crumb]="'dataRequests.title' | translate" crumbLink="/xrm/admin/data-protection/dsr">
        <ng-container titleNote>
          <span class="chip" data-kind>{{ words.kind(asked.request_type) }}</span>
          <base-status [label]="words.state(asked)" [tone]="words.tone(asked)" />
        </ng-container>
        @if (open()) { <button type="button" class="btn" [class.btn-primary]="byHand()" data-close (click)="closing.set(true)">{{ 'dataRequests.close' | translate }}</button> }
        @else if (limited()) { <button type="button" class="btn" data-allow [disabled]="busy()" (click)="allowAgain(asked)">{{ 'dataRequests.allowAgain' | translate }}</button> }
      </base-page-header>
      @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (asked.approval_request_id) {
        <p class="notice" data-approval><i class="las la-info-circle" aria-hidden="true"></i><span>{{ 'dataRequests.approving' | translate }}</span>&ngsp;<a routerLink="/xrm/admin/approvals">{{ 'dataRequests.approvals' | translate }}</a></p>
      } @else if (asked.status === 'blocked') {
        <p class="notice" data-tone="danger" data-blocked><i class="las la-gavel" aria-hidden="true"></i><span>{{ 'dataRequests.stopped' | translate: { matter: asked.block_reason ?? '' } }}</span>&ngsp;<a routerLink="/xrm/admin/data-protection/legal-holds">{{ 'dataRequests.holds' | translate }}</a></p>
      }
      <div class="with-aside">
        <div class="page-stack">
          @if (open()) {
            <xrm-request-places [request]="asked" [busy]="busy()" (answered)="answer(asked, $event)" />
          } @else {
            <h2>{{ 'dataRequests.done' | translate }}</h2>
            @if (asked.resolution) { <div class="card" data-resolution><p class="as-written" dir="auto">{{ asked.resolution }}</p></div> }
            @if (outcome().length) {
              <base-data-table testId="request-outcome" rowKey="entity_logicalname" [columns]="columns()" [rows]="outcome()" [label]="'dataRequests.done' | translate">
                @if (files()) {
                  <ng-template [baseRowActions]="outcome()" let-row>
                    @if (row.file) { <a class="btn btn-sm" download [attr.data-file]="row.entity_logicalname" [href]="service.file(asked.id, row.entity_logicalname)">{{ 'dataRequests.download' | translate }}</a> }
                  </ng-template>
                }
              </base-data-table>
              @if (files()) { <p class="hint">{{ 'dataRequests.fileHint' | translate }}</p> }
            } @else if (!asked.resolution) {
              <div class="card"><base-message kind="empty" icon="las la-folder-open" [heading]="'dataRequests.nothingDone' | translate" /></div>
            }
          }
        </div>
        <div class="page-stack">
          <div class="card">
            <dl class="facts" data-testid="request-facts">
              <dt>{{ 'dataRequests.received' | translate }}</dt><dd>{{ format.day(asked.requested_at) }}</dd>
              <dt>{{ 'dataRequests.recordedBy' | translate }}</dt><dd><xrm-record-name [id]="asked.requested_by" /></dd>
              @if (asked.due_at) { <dt>{{ 'dataRequests.dueBy' | translate }}</dt><dd><base-due-day [at]="asked.due_at" [done]="!open()" /></dd> }
              @if (asked.law) { <dt>{{ 'dataRequests.law' | translate }}</dt><dd dir="auto">{{ asked.law }}</dd> }
              @if (asked.fulfilled_at) { <dt>{{ 'dataRequests.answered' | translate }}</dt><dd>{{ format.day(asked.fulfilled_at) }}</dd> }
              @if (asked.lifted_at) { <dt>{{ 'dataRequests.allowedAgain' | translate }}</dt><dd>{{ format.day(asked.lifted_at) }}</dd> }
            </dl>
          </div>
        </div>
      </div>
      @if (closing()) { <xrm-close-request [request]="asked.id" (saved)="closed($event)" (closed)="closing.set(false)" /> }
    } @else {
      <base-page-header [heading]="'dataRequests.title' | translate" [crumb]="'dataRequests.title' | translate" crumbLink="/xrm/admin/data-protection/dsr" />
      @if (missing()) { <div class="card"><base-message kind="empty" icon="las la-user-shield" [heading]="'dataRequests.missing' | translate" [text]="'dataRequests.missingText' | translate" /></div> }
      @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else { <base-message kind="loading" /> }
    }
  `,
  styles: '.as-written { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }',
})
export class DataRequestPageComponent {
  private readonly dialogs = inject(DialogService);
  protected readonly service = inject(DataRequestsService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(RequestWords);

  readonly id = input.required<string>();
  /** It was recorded a moment ago. */
  readonly isNew = input(false, { transform: booleanAttribute });

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.open(id));
  /** The one the address names; the one before it stays away while this one loads. */
  protected readonly request = computed<DataRequestPage | null>(() => { const found = this.found.value(); return found?.id === this.id() ? found : null; });
  protected readonly missing = computed(() => this.found.problem()?.kind === 'not_found');

  protected readonly open = computed(() => { const asked = this.request(); return !!asked && waits(asked); });
  /** A correction and an objection are answered outside this page, so closing them is what there is to do here. */
  protected readonly byHand = computed(() => { const kind = this.request()?.request_type; return kind === 'rectification' || kind === 'objection'; });
  protected readonly limited = computed(() => { const asked = this.request(); return asked?.request_type === 'restriction' && asked.status === 'fulfilled' && !asked.lifted_at && asked.outcome.length > 0; });

  /** What the answer covered; an empty list a copy says nothing about. */
  protected readonly outcome = computed(() => (this.request()?.outcome ?? []).filter(one => one.records || one.withheld));
  protected readonly files = computed(() => this.outcome().some(one => one.file));
  protected readonly columns = computed<DataColumn<RequestOutcome>[]>(() => {
    const { words } = this;
    const columns: DataColumn<RequestOutcome>[] = [
      { key: 'entity_logicalname', label: words.say('type'), value: row => words.thing(row.entity_logicalname) },
      { key: 'records', label: words.say(`did.${this.request()?.request_type}`), kind: 'number' },
    ];
    if (this.outcome().some(one => one.withheld)) columns.push({ key: 'withheld', label: words.say('withheld'), kind: 'number' });
    return columns;
  });

  protected readonly closing = signal(false);
  protected readonly busy = signal(false);
  /** What was just done, said on the page it was done on. */
  private readonly told = signal<{ at: string; key: string } | null>(null);
  protected readonly said = computed(() => {
    const [told, asked] = [this.told(), this.request()];
    // Without a file the page itself says that nothing was found.
    if (told?.at === this.id()) return told.key === 'copied' && !this.files() ? null : this.words.say(told.key);
    return this.isNew() && this.open() && asked?.due_at ? this.words.say('recorded', { day: this.format.day(asked.due_at) }) : null;
  });
  private readonly refused = signal<{ at: string; words: string } | null>(null);
  protected readonly failed = computed(() => (this.refused()?.at === this.id() ? this.refused()!.words : null));

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async answer(asked: DataRequestPage, places: readonly SubjectPlace[]): Promise<void> {
    if (this.busy()) return;
    const scopes = places.map(({ entity_logicalname, match_attribute }) => ({ entity_logicalname, match_attribute }));
    if (asked.request_type === 'erasure') return this.erase(asked, scopes, recordsIn(places));
    if (asked.request_type === 'restriction') return this.run(this.service.limit(asked.id, scopes), () => 'limited');
    const abroad = asked.copies_leave_region;
    if (abroad && !await this.dialogs.confirm({
      title: this.words.say('abroad'), message: this.words.say('abroadText', { region: abroad }), confirmText: this.words.say('do.copy'), variant: 'warning',
    })) return;
    return this.run(this.service.copy(asked, scopes, !!abroad), () => 'copied');
  }

  private async erase(asked: DataRequestPage, scopes: DataScope[], records: number): Promise<void> {
    if (!await this.dialogs.confirm({
      title: this.words.say('eraseAsk', { reference: asked.subject_reference }),
      message: records ? this.words.count('eraseText', records) : this.words.say('eraseListsText'),
      confirmText: this.words.say('do.erase'), variant: 'danger',
    })) return;
    return this.run(this.service.erase(asked.id, scopes), answer => (answer.approval_pending ? 'sentForApproval' : answer.status === 'blocked' ? null : 'erased'));
  }

  protected async allowAgain(asked: DataRequestPage): Promise<void> {
    if (this.busy() || !await this.dialogs.confirm({
      title: this.words.say('allowAsk'), message: this.words.say('allowText'), confirmText: this.words.say('allowAgain'),
    })) return;
    return this.run(this.service.allowAgain(asked.id), () => 'allowed');
  }

  protected closed(end: 'fulfilled' | 'rejected'): void {
    this.closing.set(false);
    this.say(`closed.${end}`);
  }

  /** Sends an answer and says how it went; `null` when the page shows that by itself. */
  private async run<T>(ask: Observable<T>, outcome: (answer: T) => string | null): Promise<void> {
    this.busy.set(true);
    try {
      this.say(outcome(await firstValueFrom(ask)));
    } catch (error) {
      this.told.set(null);
      this.refused.set({ at: this.id(), words: this.words.fault(error) });
      this.reload();
    } finally {
      this.busy.set(false);
    }
  }

  private say(key: string | null): void {
    this.refused.set(null);
    this.told.set(key ? { at: this.id(), key } : null);
    this.reload();
  }
}

/** How many records these places hold; one that two of them hold counts once, as far as they list theirs. */
function recordsIn(places: readonly SubjectPlace[]): number {
  const listed = new Set(places.flatMap(place => place.record_ids));
  return places.reduce((sum, place) => sum + place.records - place.record_ids.length, listed.size);
}
