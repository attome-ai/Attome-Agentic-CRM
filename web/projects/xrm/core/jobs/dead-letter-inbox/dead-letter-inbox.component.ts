import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { jobName } from '../job-names';

/** `attome_api::dead_letter_inbox::DeadLetterGroup`. */
export interface DeadLetterGroup {
  cause_group: string;
  source: string;
  step: string | null;
  error_kind: string;
  count: number;
  first_seen: string;
  last_seen: string;
  sample_message: string | null;
}

/** `attome_core::dead_letter::DeadLetter`. */
export interface DeadLetterItem {
  source: string;
  id: string;
  step: string | null;
  error_kind: string;
  cause_group: string;
  message: string | null;
  first_seen: string;
  attempts: number;
  payload_ref: string | null;
}

/** `attome_api::dead_letter_inbox::GroupReplayStarted`. */
interface GroupReplayStarted {
  preview: { outcome: string; reason: string | null };
  queued: number;
  rate_per_minute: number;
}

type Trend = 'new' | 'active' | 'quiet';

const TONES: Record<Trend, Tone> = { new: 'info', active: 'warning', quiet: 'neutral' };
const ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const ADDRESS = '/api/v1/admin/dead-letters';

/** How a group is moving: first failed in the last day, failed again in the last hour, or neither. */
export function trend(group: DeadLetterGroup, now = Date.now()): Trend {
  const hour = 3_600_000;
  if (now - Date.parse(group.first_seen) < 24 * hour) return 'new';
  return now - Date.parse(group.last_seen) < hour ? 'active' : 'quiet';
}

/**
 * M5-T3: everything that failed for good (webhooks, flow runs, background
 * jobs), grouped by cause. A group runs again at a chosen speed once its
 * oldest item went through; an item is given up only with a reason, which
 * goes into the audit log. No payload is shown, and the server sends none.
 */
@Component({
  selector: 'xrm-dead-letter-inbox',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'deadLetterInbox.title' | translate" [lead]="'deadLetterInbox.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @for (warning of groups.value()?.warnings; track warning) { <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ warning }}</p> }

      <base-data-table rowKey="cause_group" testId="dead-letters" sort="-last_seen" [columns]="columns()" [rows]="groups.value()?.items" [error]="groups.error()"
                       [label]="'deadLetterInbox.title' | translate" [emptyHeading]="'deadLetterInbox.none' | translate" [emptyText]="'deadLetterInbox.noneText' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="groups.value()?.items" let-group>
          <button type="button" class="btn btn-sm" [attr.data-show]="group.cause_group" (click)="look(group)">{{ 'deadLetterInbox.show' | translate }}</button>
          <button type="button" class="btn btn-sm" [attr.data-replay]="group.cause_group" (click)="ask(group)">{{ 'deadLetterInbox.replayGroup' | translate }}</button>
        </ng-template>
      </base-data-table>

      <base-modal testId="replay-group" [open]="asked() !== null" [heading]="askHeading()" (closed)="asked.set(null)">
        <p>{{ 'deadLetterInbox.askText' | translate }}</p>
        <label class="field"><span>{{ 'deadLetterInbox.rate' | translate }}</span>
          <input type="number" min="1" max="600" step="1" data-testid="replay-rate" [value]="rate()" (input)="rate.set($any($event.target).valueAsNumber)" />
          <span class="hint">{{ 'deadLetterInbox.rateHint' | translate }}</span></label>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="asked.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="button" class="btn btn-primary" data-testid="replay-go" [disabled]="busy() || !rateFits()" (click)="replayGroup()">{{ 'deadLetterInbox.replayGroup' | translate }}</button>
        </ng-container>
      </base-modal>

      <base-modal side wide testId="group-items" [open]="shown() !== null" [heading]="itemsHeading()" [lead]="itemsLead()" (closed)="shown.set(null)">
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        @if (giving(); as item) {
          <form id="give-up" class="field-stack" (submit)="$event.preventDefault(); discard(item)">
            <p>{{ 'deadLetterInbox.discardText' | translate }}</p>
            <label class="field"><span>{{ 'deadLetterInbox.reason' | translate }}</span>
              <textarea rows="3" required maxlength="500" data-testid="discard-reason" [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
          </form>
        } @else {
          <base-data-table rowKey="id" testId="dead-items" sort="-first_seen" [columns]="itemColumns()" [rows]="items.value()?.items" [error]="items.error()"
                           [label]="'deadLetterInbox.items' | translate" [emptyHeading]="'deadLetterInbox.noItems' | translate" (retry)="reload()">
            <ng-template [baseRowActions]="items.value()?.items" let-item>
              <button type="button" class="btn btn-sm" [attr.data-replay-item]="item.id" [disabled]="busy()" (click)="replay(item)">{{ 'deadLetterInbox.replay' | translate }}</button>
              <button type="button" class="btn btn-sm btn-danger" [attr.data-discard]="item.id" (click)="give(item)">{{ 'deadLetterInbox.discard' | translate }}</button>
            </ng-template>
          </base-data-table>
        }
        @if (giving()) {
          <ng-container modalActions>
            <button type="button" class="btn" (click)="giving.set(null)">{{ 'work.keep' | translate }}</button>
            <button type="submit" form="give-up" class="btn btn-danger-fill" data-testid="discard-go" [disabled]="busy() || !reason().trim()">{{ 'deadLetterInbox.discard' | translate }}</button>
          </ng-container>
        }
      </base-modal>
    </section>
  `,
})
export class DeadLetterInboxComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly groups = answerTo(() => this.turn() + 1, () =>
    this.sdk.get<{ items: DeadLetterGroup[]; warnings?: string[] }>(`${ADDRESS}/groups`, { query: { page_size: '200' } }));
  /** The group whose items are shown. */
  protected readonly shown = signal<DeadLetterGroup | null>(null);
  protected readonly items = answerTo(() => {
    const group = this.shown()?.cause_group;
    return group ? { group, turn: this.turn() } : null;
  }, ({ group }) => this.sdk.get<{ items: DeadLetterItem[] }>(ADDRESS, { query: { group, page_size: '200' } }));

  /** The group somebody is about to run again. */
  protected readonly asked = signal<DeadLetterGroup | null>(null);
  protected readonly rate = signal(60);
  protected readonly rateFits = computed(() => Number.isInteger(this.rate()) && this.rate() >= 1 && this.rate() <= 600);
  /** The item somebody is about to give up. */
  protected readonly giving = signal<DeadLetterItem | null>(null);
  protected readonly reason = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly askHeading = computed(() => {
    const count = this.asked()?.count ?? 0;
    return this.say('ask', { count, n: this.format.number(count) });
  });
  protected readonly itemsHeading = computed(() => {
    const group = this.shown();
    return group ? this.what(group) : this.say('items');
  });
  protected readonly itemsLead = computed(() => {
    const group = this.shown();
    return group ? this.say(`kinds.${group.error_kind}`) : '';
  });

  protected readonly columns = computed<DataColumn<DeadLetterGroup>[]>(() => [
    { key: 'what', label: this.say('what'), value: group => this.what(group), note: group => this.where(group) },
    { key: 'why', label: this.say('why'), value: group => this.say(`kinds.${group.error_kind}`), note: group => group.sample_message },
    { key: 'count', label: this.say('count'), kind: 'number' },
    { key: 'trend', label: this.say('state'), kind: 'status', value: group => this.say(`trend.${trend(group)}`), tone: group => TONES[trend(group)] },
    { key: 'last_seen', label: this.say('last'), kind: 'moment' },
  ]);

  protected readonly itemColumns = computed<DataColumn<DeadLetterItem>[]>(() => [
    { key: 'first_seen', label: this.say('failedAt'), kind: 'moment' },
    { key: 'message', label: this.say('message') },
    { key: 'attempts', label: this.say('attempts'), kind: 'number' },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected look(group: DeadLetterGroup): void {
    this.begin();
    this.giving.set(null);
    this.shown.set(group);
  }

  protected ask(group: DeadLetterGroup): void {
    this.begin();
    this.asked.set(group);
  }

  protected give(item: DeadLetterItem): void {
    this.begin();
    this.reason.set('');
    this.giving.set(item);
  }

  /** Runs the group's oldest item; the server lets the others follow only when that one went through. */
  protected replayGroup(): void {
    const group = this.asked();
    if (!group || !this.rateFits() || this.busy()) return;
    this.busy.set(true);
    this.sdk.post<GroupReplayStarted>(`${ADDRESS}/groups/replay`, { body: { cause_group: group.cause_group, rate_per_minute: this.rate() } }).subscribe({
      next: ({ preview, queued, rate_per_minute }) => {
        this.busy.set(false);
        if (preview.outcome !== 'replayed') {
          this.failed.set(this.outcome(preview));
          return;
        }
        this.asked.set(null);
        this.done.set(this.say('started', { count: queued, n: this.format.number(queued), rate: this.format.number(rate_per_minute) }));
        this.reload();
      },
      error: (e: ApiError) => this.stop(e),
    });
  }

  protected replay(item: DeadLetterItem): void {
    if (this.busy()) return;
    this.begin();
    this.busy.set(true);
    this.sdk.post<{ outcome: string; reason: string | null }>(this.address(item, 'replay'), { body: {} }).subscribe({
      next: answer => {
        this.busy.set(false);
        if (answer.outcome === 'replayed') this.finish('replayed');
        else this.failed.set(this.outcome(answer));
        this.reload();
      },
      error: (e: ApiError) => this.stop(e),
    });
  }

  protected discard(item: DeadLetterItem): void {
    const reason = this.reason().trim();
    if (!reason || this.busy()) return;
    this.busy.set(true);
    this.sdk.post<unknown>(this.address(item, 'discard'), { body: { reason } }).subscribe({
      next: () => {
        this.busy.set(false);
        this.giving.set(null);
        this.finish('discarded');
        this.reload();
      },
      error: (e: ApiError) => this.stop(e),
    });
  }

  private begin(): void {
    this.done.set(null);
    this.failed.set(null);
  }

  /** The panel closes with its last item. */
  private finish(key: string): void {
    this.done.set(this.say(key));
    if ((this.items.value()?.items.length ?? 0) <= 1) this.shown.set(null);
  }

  private stop(e: ApiError): void {
    this.busy.set(false);
    this.failed.set(this.lang.errorText(e));
  }

  private outcome({ outcome, reason }: { outcome: string; reason: string | null }): string {
    return outcome === 'refused' && reason ? this.say('refused', { reason }) : this.say('gone');
  }

  private address(item: DeadLetterItem, action: 'replay' | 'discard'): string {
    return `${ADDRESS}/${encodeURIComponent(item.source)}/${encodeURIComponent(item.id)}/${action}`;
  }

  private what({ source, step }: DeadLetterGroup): string {
    return step && source.endsWith('jobs') ? jobName(step, this.lang.current()) : this.say(`sources.${source}`);
  }

  private where({ source, step }: DeadLetterGroup): string | null {
    if (source.endsWith('jobs')) return this.say(`sources.${source}`);
    return step && !ID.test(step) ? step : null;
  }

  private say(key: string, values?: Record<string, unknown>): string { return this.lang.translate(`deadLetterInbox.${key}`, values); }
}
