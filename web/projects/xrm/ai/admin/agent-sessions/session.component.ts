import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames, actionWords } from '@attome/xrm/core/shipped-names';

import { AdminAiService, type AgentSessionSummary } from '../../services/admin-ai.service';
import { placeWords, publishedAgents, riskWords } from '../../words';
import { SessionStepsComponent } from './steps.component';

/** The two ways a session looks things up. */
const MODES = ['tool_invoked', 'pre_retrieved'];

/** One session: what it may do, and every step it took. */
@Component({
  selector: 'xrm-agent-session',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, MomentPipe, RecordNameComponent, SessionStepsComponent, TranslatePipe],
  template: `
    <base-modal side wide testId="session" [open]="true" [heading]="agent()" [lead]="say('states.' + session().status)" (closed)="closed.emit()">
      <div class="page-stack">
        <dl class="facts">
          <dt>{{ 'agentSessions.person' | translate }}</dt><dd><xrm-record-name link [entity]="person" [id]="session().owner_user_id" /></dd>
          <dt>{{ 'agentSessions.place' | translate }}</dt><dd>{{ place() }}</dd>
          <dt>{{ 'agentSessions.started' | translate }}</dt><dd>{{ session().started_at | moment }}</dd>
          <dt>{{ 'agentSessions.may' | translate }}</dt>
          <dd data-may>
            @switch (may()) {
              @case ('all') { {{ 'agentSessions.mayAll' | translate: { most: most() } }} }
              @case ('nothing') { <strong>{{ 'agentSessions.mayNothing' | translate }}</strong> }
              @case ('unread') { {{ 'agentSessions.mayUnread' | translate }} }
              @default { <ul class="chip-list">@for (one of allowed(); track one.id) { <li class="chip">{{ one.name }}</li> }</ul> }
            }
          </dd>
          @if (session().capability_pack_refs?.length) {
            <dt>{{ 'agentSessions.packs' | translate }}</dt>
            <dd><ul class="chip-list">@for (one of session().capability_pack_refs; track one.id) { <li class="chip"><xrm-record-name link entity="ai_capability_pack" [id]="one.id" /></li> }</ul></dd>
          }
          <dt>{{ 'agentSessions.knowledge' | translate }}</dt>
          <dd data-mode>{{ mode(session().retrieval_mode) }}@if (later(); as next) { <br /><span class="hint" data-later>{{ 'agentSessions.knowledgeNow' | translate: { mode: mode(next) } }}</span> }</dd>
        </dl>
        @if (session().tainted) { <p class="notice" data-tone="info" data-outside><i class="las la-info-circle" aria-hidden="true"></i>{{ 'agentSessions.outside' | translate }}</p> }
        <h3>{{ 'agentSessions.steps' | translate }}</h3>
        <xrm-session-steps [session]="session().id" />
        @if (children.value()?.items?.length) {
          <h3>{{ 'agentSessions.handedOn' | translate }}</h3>
          @for (child of children.value()?.items; track child.id) {
            <details class="card" [attr.data-child]="child.id" (toggle)="read(child.id)"><summary>{{ agents.name(child.agent_object_ref) }} <span class="hint">{{ child.started_at | moment }}</span></summary>@if (looked().includes(child.id)) { <xrm-session-steps [session]="child.id" /> }</details>
          }
        }
      </div>
    </base-modal>
  `,
  styles: 'h3 { margin: 0; }',
})
export class AgentSessionComponent {
  private readonly service = inject(AdminAiService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  protected readonly agents = publishedAgents();

  readonly session = input.required<AgentSessionSummary>();
  readonly closed = output<void>();

  protected readonly person = PERSON;
  protected readonly children = answerTo(() => this.session().id, id => this.service.sessionChildren(id));
  protected readonly agent = computed(() => { const id = this.session().agent_definition_ref; return id ? this.names.record('ai_agent', id) || this.lang.translate('aiWords.agentGone') : this.say('assistant'); });
  protected readonly place = computed(() => placeWords(this.lang, this.session().surface));
  protected readonly most = computed(() => riskWords(this.lang, this.session().risk_ceiling));

  /** No list means "not narrowed by one", an empty list means "nothing": the two are never mixed up. */
  protected readonly may = computed<'all' | 'nothing' | 'listed' | 'unread'>(() => {
    const allowed: unknown = this.session().allowed_action_ids;
    if (allowed === null || allowed === undefined) return 'all';
    if (!Array.isArray(allowed)) return 'unread';
    return allowed.length ? 'listed' : 'nothing';
  });
  protected readonly allowed = computed(() => (this.may() === 'listed' ? this.session().allowed_action_ids! : []).map(id => ({ id, name: actionWords(id) })));
  /** What the agent is set to by now, where that differs: it holds for its next session only. */
  protected readonly later = computed(() => { const now = this.session().agent_retrieval_mode; return now && now !== this.session().retrieval_mode ? now : null; });

  /** The handed-on sessions that were opened: their steps are read only then. */
  protected readonly looked = signal<string[]>([]);

  protected read(child: string): void { if (!this.looked().includes(child)) this.looked.update(all => [...all, child]); }
  protected say(key: string): string { return this.lang.translate(`agentSessions.${key}`); }
  protected mode(mode: string): string { return this.say(`modes.${MODES.includes(mode) ? mode : 'unrecognised'}`); }
}
