import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe, compareText } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, type Tone, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { actionWords } from '@attome/xrm/core/shipped-names';

/** Something the assistant or an agent wants to do for the reader (`deferred::DeferredAction`). */
export interface DeferredAction {
  id: string;
  action_id: string;
  initiator: 'user' | 'agent';
  agent_session_id: string | null;
  /** `null` while it waits for a decision. */
  run_at: string | null;
  status: string;
  reason: string | null;
  created_at: string;
}

const ACTIONS = '/api/v1/ai/deferred-actions';
const TONES: Record<string, Tone> = { pending: 'info', running: 'info', executed: 'good', cancelled: 'neutral', invalidated: 'warning', approval_required: 'warning', failed: 'danger' };

/** What the assistant and the agents have prepared for the reader: to decide on, or to stop before it runs. */
@Component({
  selector: 'xrm-ai-pending-actions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiPending.title' | translate" [lead]="'aiPending.lead' | translate" />
      <base-outcome [work]="work" />
      @if (prepared().length) {
        <div class="lead"><h2>{{ 'aiPending.review' | translate }}</h2><p class="muted">{{ 'aiPending.reviewLead' | translate }}</p></div>
        @for (one of prepared(); track one.session) {
          <section class="card" [attr.data-session]="one.session">
            <div class="section-header">
              <h3>{{ since(one.items) }}</h3>
              <div class="btn-row">
                <button type="button" class="btn" data-discard-all [disabled]="work.busy()" (click)="discardAll(one.session)">{{ 'aiPending.discardAll' | translate }}</button>
                <button type="button" class="btn btn-primary" data-apply-all [disabled]="work.busy()" (click)="decide(true, { agent_session_id: one.session })">{{ 'aiPending.applyAll' | translate }}</button>
              </div>
            </div>
            <ul class="row-list">
              @for (action of one.items; track action.id) {
                <li [attr.data-action]="action.id">
                  <div class="row-text"><strong>{{ words(action.action_id) }}</strong>@if (action.reason) { <span class="row-note" dir="auto">{{ action.reason }}</span> }</div>
                  <button type="button" class="btn-text" data-discard [disabled]="work.busy()" (click)="decide(false, { ids: [action.id] })">{{ 'aiPending.discard' | translate }}</button>
                  <button type="button" class="btn btn-sm" data-apply [disabled]="work.busy()" (click)="decide(true, { ids: [action.id] })">{{ 'aiPending.apply' | translate }}</button>
                </li>
              }
            </ul>
          </section>
        }
        <h2>{{ 'aiPending.others' | translate }}</h2>
      }
      <base-data-table testId="held" [columns]="columns()" [rows]="others()" [error]="found.error()" (retry)="reload()" [label]="'aiPending.others' | translate"
                       [emptyHeading]="'aiPending.none' | translate" [emptyText]="'aiPending.noneText' | translate">
        <ng-template [baseRowActions]="others()" let-row>
          @if (row.status === 'pending') { <button type="button" class="btn btn-sm" data-stop [disabled]="work.busy()" (click)="stop(row)">{{ 'aiPending.stop' | translate }}</button> }
        </ng-template>
      </base-data-table>
    </section>
  `,
  styles: '.lead :is(h2, p) { margin: 0; }',
})
export class AiPendingActionsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly dialogs = inject(DialogService);

  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<DeferredAction>(ACTIONS));
  protected readonly work = pageWork(() => this.reload());
  protected readonly words = actionWords;
  /** What waits for a decision, one card for each agent's work, in the order it would run. */
  protected readonly prepared = computed(() => {
    const bySession = new Map<string, DeferredAction[]>();
    const oldestFirst = [...(this.found.value() ?? [])].sort((a, b) => compareText(a.created_at, b.created_at));
    for (const one of oldestFirst) {
      if (one.status === 'staged' && one.agent_session_id) bySession.set(one.agent_session_id, [...(bySession.get(one.agent_session_id) ?? []), one]);
    }
    return [...bySession].map(([session, items]) => ({ session, items }));
  });
  protected readonly others = computed(() => this.found.value()?.filter(one => one.status !== 'staged') ?? null);
  protected readonly columns = computed<DataColumn<DeferredAction>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiPending.${key}`);
    return [
      { key: 'action_id', label: say('what'), value: row => actionWords(row.action_id), note: row => row.reason },
      { key: 'initiator', label: say('who'), value: row => say(`by.${row.initiator}`) },
      { key: 'status', label: say('state'), kind: 'status', value: row => (row.status in TONES ? say(`status.${row.status}`) : row.status), tone: row => TONES[row.status] ?? 'neutral' },
      { key: 'run_at', label: say('runs'), kind: 'moment' },
      { key: 'created_at', label: say('asked'), kind: 'moment' },
    ];
  });

  protected since(items: DeferredAction[]): string {
    return this.lang.translate('aiPending.prepared', { count: items.length, n: this.format.number(items.length), when: this.format.ago(items[0].created_at) });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async discardAll(session: string): Promise<void> {
    const say = (key: string) => this.lang.translate(`aiPending.${key}`);
    if (await this.dialogs.confirm({ title: say('askDiscard'), message: say('askDiscardText'), confirmText: say('discardAll'), variant: 'danger' })) await this.decide(false, { agent_session_id: session });
  }

  /** Runs or drops what was prepared: single things, or all of one agent's work. */
  protected async decide(apply: boolean, which: { agent_session_id: string } | { ids: string[] }): Promise<void> {
    await this.work.run(this.sdk.post(`${ACTIONS}/${apply ? 'apply' : 'discard'}`, { body: which }), this.lang.translate(apply ? 'aiPending.applied' : 'aiPending.discarded'));
  }

  protected async stop(action: DeferredAction): Promise<void> {
    await this.work.run(this.sdk.post(`${ACTIONS}/${encodeURIComponent(action.id)}/cancel`, { body: {} }), this.lang.translate('aiPending.stopped'), this.lang.translate('aiPending.tooLate'));
  }
}
