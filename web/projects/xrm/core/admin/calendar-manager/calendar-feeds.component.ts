import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, type CalendarFeed } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom, type Observable } from 'rxjs';

/** Why an online calendar was not read, as a key of the catalogue, from what the server keeps (`HTTP 404`, `the feed did not answer`). Pure. */
export function feedProblem(error: string): string {
  if (/^HTTP 40[14]|^HTTP 410/.test(error)) return 'gone';
  if (/^HTTP 40[13]/.test(error)) return 'closed';
  if (/^HTTP|did not answer|broke off|private address/.test(error)) return 'silent';
  return /larger than|more than/.test(error) ? 'large' : 'other';
}

/** The online calendars (iCal) whose all-day events become days off. */
@Component({
  selector: 'xrm-calendar-feeds',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <p>{{ 'calendarManager.feedsLead' | translate }}</p>
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (address() === null && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-add-feed (click)="failed.set(null); address.set('')">{{ 'calendarManager.addFeed' | translate }}</button></div>
    <base-data-table testId="calendar-feeds" sort="url" [columns]="columns()" [rows]="feeds.value()" [error]="feeds.error()" (retry)="reload()"
                     [label]="'calendarManager.tab.feeds' | translate" [emptyHeading]="'calendarManager.noFeeds' | translate" [emptyText]="'calendarManager.noFeedsText' | translate">
      <ng-template [baseRowActions]="feeds.value()" let-row>
        <button type="button" class="btn btn-sm" [attr.data-remove-feed]="row.id" [disabled]="busy()" (click)="remove(row)">{{ 'calendarManager.remove' | translate }}</button>
      </ng-template>
    </base-data-table>

    <base-modal testId="feed-form" [open]="address() !== null" [heading]="'calendarManager.addFeed' | translate" (closed)="address.set(null)">
      <form id="feed-form" class="field-stack" (submit)="$event.preventDefault(); add()">
        <label class="field"><span>{{ 'calendarManager.address' | translate }}</span>
          <input type="url" dir="ltr" required pattern="https://.+" placeholder="https://" data-feed-address [value]="address() ?? ''" (input)="address.set($any($event.target).value)" />
          <span class="hint">{{ 'calendarManager.addressHint' | translate }}</span></label>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="address.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="feed-form" class="btn btn-primary" data-feed-save [disabled]="busy()">{{ 'calendarManager.addThem' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CalendarFeedsComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);

  readonly calendar = input.required<CalendarAdminItem>();

  private readonly turn = signal(0);
  protected readonly feeds = answerTo(() => `${this.calendar().id} ${this.turn()}`, () => this.service.listFeeds(this.calendar().id));
  /** What the form holds while it is open. */
  protected readonly address = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<CalendarFeed>[]>(() => {
    const say = (key: string) => this.lang.translate(`calendarManager.${key}`);
    const state = (row: CalendarFeed) => (row.last_error ? 'failed' : !row.enabled ? 'off' : row.last_fetched_at ? 'read' : 'waiting');
    return [
      { key: 'url', label: say('address'), value: row => row.url, note: row => (row.last_error ? say(`feedProblem.${feedProblem(row.last_error)}`) : null) },
      { key: 'state', label: say('columns.state'), kind: 'status', value: row => say(`feedState.${state(row)}`), tone: row => ({ failed: 'danger', off: 'neutral', read: 'good', waiting: 'info' } as const)[state(row)] },
      { key: 'last_fetched_at', label: say('columns.read'), kind: 'ago', value: row => row.last_fetched_at },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected add(): void {
    const url = this.address()?.trim();
    if (url) void this.send(this.service.createFeed({ calendar_id: this.calendar().id, url, enabled: true }), 'feedAdded');
  }

  protected async remove(feed: CalendarFeed): Promise<void> {
    if (!await this.dialogs.confirm({
      title: this.lang.translate('calendarManager.removeFeedAsk'), message: this.lang.translate('calendarManager.removeFeed'),
      confirmText: this.lang.translate('calendarManager.remove'), variant: 'danger',
    })) return;
    void this.send(this.service.deleteFeed(feed.id), 'feedRemoved');
  }

  private async send(request: Observable<unknown>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(request, { defaultValue: null });
      this.address.set(null);
      this.done.set(this.lang.translate(`calendarManager.${done}`));
      this.reload();
    } catch (error) {
      this.failed.set((error as ApiError).kind === 'validation' ? this.lang.translate('calendarManager.addressRefused') : this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
