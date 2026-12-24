import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';

import { CHANGES, DELIVERY_STATES, TEST_TYPE, type WebhookDelivery, WebhooksService } from './webhooks.service';

const SIZE = 50;
const TONES: Record<string, Tone> = { pending: 'neutral', delivering: 'info', delivered: 'good', failed: 'warning', dead_letter: 'danger' };
/** Why there was no answer, by how the server says it. */
const REASONS: Record<string, string> = {
  'webhook delivery timed out': 'late', 'webhook delivery could not connect': 'unreachable', 'webhook delivery failed': 'broken',
  'subscription is no longer active': 'off', 'subscription no longer exists': 'off',
};

/** Every call of one webhook, the newest first, and how it went. */
@Component({
  selector: 'xrm-webhook-deliveries',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  template: `
    <base-data-table testId="webhook-calls" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="again.set(again() + 1)" [label]="'webhooksPage.calls' | translate"
                     [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [emptyHeading]="(state() ? 'webhooksPage.noneSuch' : 'webhooksPage.noCalls') | translate" [emptyText]="state() ? '' : ('webhooksPage.noCallsText' | translate)">
      <select tableFilter data-state [attr.aria-label]="'webhooksPage.state' | translate" (change)="narrow($any($event.target).value)">
        <option value="" [selected]="!state()">{{ 'webhooksPage.everyState' | translate }}</option>
        @for (one of states; track one) { <option [value]="one" [selected]="state() === one">{{ 'webhooksPage.states.' + one | translate }}</option> }
      </select>
    </base-data-table>
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class WebhookDeliveriesComponent {
  private readonly service = inject(WebhooksService);
  private readonly lang = inject(LangService);
  private readonly types = inject(EntityNames);
  private readonly names = inject(RecordNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly webhook = input.required<string>();
  readonly state = input<string>();
  /** Goes up when calls were set off; the list then follows them for a while. */
  readonly turn = input(0);

  protected readonly size = SIZE;
  protected readonly states = DELIVERY_STATES;
  protected readonly again = signal(0);
  /** How often the list still looks for itself whether waiting calls have arrived. */
  private readonly looks = linkedSignal<number>(() => (this.turn() ? 20 : 0));
  protected readonly page = linkedSignal({ source: () => `${this.webhook()} ${this.state()}`, computation: () => 1 });
  protected readonly found = answerTo(
    () => ({ webhook: this.webhook(), state: this.state() ?? '', page: this.page(), turn: this.turn(), again: this.again() }),
    ({ webhook, state, page }) => this.service.deliveries(webhook, state, page, SIZE),
  );
  protected readonly columns = computed<DataColumn<WebhookDelivery>[]>(() => {
    const say = (key: string) => this.lang.translate(`webhooksPage.${key}`);
    return [
      { key: 'at', label: say('at'), kind: 'moment', value: row => row.last_attempted_at ?? row.created_at },
      { key: 'what', label: say('what'), value: row => this.what(row) },
      { key: 'record', label: say('record'), value: row => this.record(row), link: row => (this.record(row) ? `/xrm/entity/${row.event_entity_logicalname}/form?id=${row.event_record_id}` : null) },
      { key: 'status', label: say('state'), kind: 'status', value: row => (row.status in TONES ? say(`states.${row.status}`) : row.status), tone: row => TONES[row.status] ?? 'neutral' },
      { key: 'answer', label: say('answer'), value: row => this.answer(row) },
      { key: 'attempts', label: say('tries'), kind: 'number', wideOnly: true },
    ];
  });

  constructor() {
    effect(onCleanup => {
      const waiting = this.found.value()?.items.some(({ status }) => status === 'pending' || status === 'delivering');
      if (!waiting || this.found.loading() || !this.looks()) return;
      const timer = setTimeout(() => { this.looks.update(left => left - 1); this.again.update(turn => turn + 1); }, 3000);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected narrow(state: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { state: state || null }, queryParamsHandling: 'merge' });
  }

  private what({ event_entity_logicalname: type, event_operation: change }: WebhookDelivery): string {
    if (type === TEST_TYPE) return this.lang.translate('webhooksPage.testCall');
    return this.lang.translate('webhooksPage.changed', { type: this.types.label(type), change: CHANGES.some(one => one === change) ? this.lang.translate(`webhooksPage.changes.${change}`) : change });
  }
  private record({ event_entity_logicalname: type, event_record_id: id }: WebhookDelivery): string | null | undefined {
    return type === TEST_TYPE || !this.types.of(type) ? null : this.names.record(type, id);
  }
  /** What the other system said, or why it said nothing. */
  private answer({ response_status, last_error }: WebhookDelivery): string | null {
    if (response_status) return this.lang.translate('webhooksPage.answered', { code: response_status });
    const reason = last_error && REASONS[last_error];
    return reason ? this.lang.translate(`webhooksPage.reasons.${reason}`) : last_error;
  }
}
