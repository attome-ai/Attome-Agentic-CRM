import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, type Tone, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { AskReasonComponent } from '../../ask-reason.component';
import { AdminAiService, type AgentSessionStatus, type AgentSessionSummary } from '../../services/admin-ai.service';
import { AiActionsService } from '../../services/ai-actions.service';
import { placeWords, riskWords } from '../../words';
import { AgentSessionComponent } from './session.component';
import { UndoSessionComponent } from './undo.component';

type Move = 'pause' | 'resume' | 'kill';

const SIZE = 50;
const STATES = ['active', 'paused', 'revoked', 'ended', 'all'] as const;
const TONES: Record<AgentSessionStatus, Tone> = { active: 'good', paused: 'warning', revoked: 'neutral', ended: 'neutral' };
const MOVES: Record<AgentSessionStatus, readonly Move[]> = { active: ['pause', 'kill'], paused: ['resume', 'kill'], revoked: [], ended: [] };
/** What works right now changes by itself. */
const LIVE = 10_000;

/** What agents are doing right now, and the way to stop one: a session keeps the rights it started with, whatever changes in its policy. */
@Component({
  selector: 'attome-ai-agent-sessions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentSessionComponent, AskReasonComponent, CellDirective, DataTableComponent, MenuComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe, UndoSessionComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'agentSessions.title' | translate" [lead]="'agentSessions.lead' | translate" />
      @if (!moving()) { <base-outcome [work]="work" /> }
      <base-data-table testId="sessions" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                       [label]="'agentSessions.title' | translate" [emptyHeading]="(shown() === 'active' ? 'agentSessions.none' : 'agentSessions.noneOf') | translate">
        <select tableFilter [attr.aria-label]="'agentSessions.state' | translate" data-state (change)="narrow($any($event.target).value)">
          @for (one of states; track one) { <option [value]="one" [selected]="one === shown()">{{ 'agentSessions.states.' + one | translate }}</option> }
        </select>
        <ng-template [baseCell]="found.value()?.items" column="owner_user_id" let-row><button type="button" class="btn-link" data-open (click)="about.set(row)">{{ person(row) }}</button></ng-template>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
            <button type="button" role="menuitem" (click)="about.set(row)">{{ 'agentSessions.open' | translate }}</button>
            @for (one of moves[row.status]; track one) { <button type="button" role="menuitem" [class.danger]="one === 'kill'" [attr.data-move]="one" (click)="ask(row, one)">{{ 'agentSessions.does.' + one | translate }}</button> }
            <hr role="separator" />
            <button type="button" role="menuitem" data-undo (click)="undoing.set({ session: row.id })">{{ 'agentSessions.undo.menu' | translate }}</button>
            @if (row.agent_definition_ref; as agent) { <button type="button" role="menuitem" class="danger" data-roll-back (click)="undoing.set({ agent })">{{ 'agentSessions.rollBack.menu' | translate }}</button> }
          </base-menu>
        </ng-template>
      </base-data-table>
    </section>

    @if (moving(); as now) {
      <xrm-ai-ask-reason [heading]="say('ask.' + now.move)" [lead]="say('askText.' + now.move, { person: person(now.session) })" [confirm]="say('does.' + now.move)" [danger]="now.move === 'kill'" [work]="work" (confirmed)="move($event)" (closed)="moving.set(null)" />
    }
    @if (about(); as session) { <xrm-agent-session [session]="session" (closed)="about.set(null)" /> }
    @if (undoing(); as what) { <xrm-undo-session [session]="what.session" [agent]="what.agent" (closed)="undoing.set(null); reload()" /> }
  `,
})
export class AiAgentSessionsComponent {
  private readonly service = inject(AdminAiService);
  private readonly actions = inject(AiActionsService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly state = input<string>();

  protected readonly size = SIZE;
  protected readonly states = STATES;
  protected readonly moves = MOVES;
  protected readonly shown = computed(() => STATES.find(one => one === this.state()) ?? 'active');
  protected readonly page = linkedSignal<string, number>({ source: this.shown, computation: () => 1 });
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ state: this.shown(), page: this.page(), turn: this.turn() }), ({ state, page }) => this.service.listAgentSessions(state, page, SIZE));
  protected readonly work = pageWork(() => this.reload());

  /** The session looked at, the one to be stopped or let go on, and what is to be undone. */
  protected readonly about = signal<AgentSessionSummary | null>(null);
  protected readonly moving = signal<{ session: AgentSessionSummary; move: Move } | null>(null);
  protected readonly undoing = signal<{ session?: string; agent?: string } | null>(null);

  protected readonly columns = computed<DataColumn<AgentSessionSummary>[]>(() => [
    { key: 'owner_user_id', label: this.say('person'), value: row => this.person(row), sortable: false },
    { key: 'agent_definition_ref', label: this.say('agent'), value: row => (row.agent_definition_ref ? this.names.record('ai_agent', row.agent_definition_ref) || this.lang.translate('aiWords.agentGone') : this.say('assistant')), sortable: false },
    { key: 'surface', label: this.say('place'), value: row => placeWords(this.lang, row.surface), sortable: false },
    { key: 'status', label: this.say('state'), kind: 'status', value: row => this.say(`states.${row.status}`), tone: row => TONES[row.status], sortable: false },
    { key: 'risk_ceiling', label: this.say('most'), value: row => riskWords(this.lang, row.risk_ceiling), sortable: false, wideOnly: true },
    { key: 'started_at', label: this.say('since'), kind: 'ago', sortable: false },
  ]);

  constructor() {
    effect(onCleanup => {
      if (this.shown() !== 'active' || this.found.loading() || this.about() || this.moving() || this.undoing()) return;
      const timer = setTimeout(() => this.reload(), LIVE);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected say(key: string, values?: Record<string, string>): string { return this.lang.translate(`agentSessions.${key}`, values); }
  protected person(session: AgentSessionSummary): string { return this.names.record(PERSON, session.owner_user_id) || this.lang.translate('names.person'); }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected narrow(state: string): void {
    this.work.clear();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { state: state === 'active' ? null : state }, queryParamsHandling: 'merge' });
  }

  protected ask(session: AgentSessionSummary, move: Move): void {
    this.work.clear();
    this.moving.set({ session, move });
  }

  /** Whatever stops short of doing it (a confirmation, an approval) has changed nothing, and says so. */
  protected async move(reason: string): Promise<void> {
    const now = this.moving();
    if (!now) return;
    const args = { session_id: now.session.id, ...(reason ? { reason } : {}) };
    const done = await this.work.run(this.actions.invoke(`agent.${now.move}`, args), outcome => this.say(outcome.status === 'completed' ? `did.${now.move}` : 'waits'));
    if (done) this.moving.set(null);
  }
}
