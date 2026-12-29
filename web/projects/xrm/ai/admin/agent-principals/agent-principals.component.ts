import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService, LangService, SdkService, TranslatePipe, inRow } from '@attome/base';
import {
  CellDirective, type DataColumn, DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, SecretOnceComponent, StatusComponent, type Tone, pageWork,
} from '@attome/base/ui';
import { RecordPickerComponent, TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { AskReasonComponent } from '../../ask-reason.component';

/** An agent with an account of its own (`GET /api/v1/admin/agents`). */
export interface AgentPrincipal {
  /** Also the id of its account. */
  id: string;
  name: string;
  sponsor_user_ref: string;
  lifecycle_state: 'active' | 'paused' | 'suspended' | 'revoked';
  /** Somebody's words, or a code when the server stopped it itself. */
  state_reason: string | null;
  /** `null` = every record type its roles allow. */
  entity_scope: string[] | null;
  created_at: string;
  row_version: number;
}

/** A key just made: its secret is in this answer only. */
interface IssuedKey { public_key: string; secret: string }

type Move = 'pause' | 'suspend' | 'resume' | 'revoke';

const AGENTS = '/api/v1/admin/agents';
const TONES: Record<AgentPrincipal['lifecycle_state'], Tone> = { active: 'good', paused: 'warning', suspended: 'danger', revoked: 'neutral' };
const MOVES: Record<AgentPrincipal['lifecycle_state'], readonly Move[]> = { active: ['pause', 'suspend', 'revoke'], paused: ['resume', 'suspend', 'revoke'], suspended: ['resume', 'revoke'], revoked: [] };
/** Why the server itself stopped one. */
const OWN_REASONS = ['sponsor_lost', 'access review'];

/** Agents that act under a name of their own: who answers for each, whether it may work, and its keys. */
@Component({
  selector: 'xrm-agent-principals',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AskReasonComponent, CellDirective, DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RecordPickerComponent, RouterLink, RowActionsDirective, SecretOnceComponent, StatusComponent, TranslatePipe, TypesPickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'agentPrincipals.title' | translate" [lead]="'agentPrincipals.lead' | translate">
        @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="start()">{{ 'agentPrincipals.add' | translate }}</button> }
      </base-page-header>
      @if (!panel()) { <base-outcome [work]="work" /> }
      <base-data-table testId="agent-identities" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'agentPrincipals.title' | translate"
                       [emptyHeading]="'agentPrincipals.none' | translate" [emptyText]="'agentPrincipals.noneText' | translate">
        <ng-template [baseCell]="found.value()" column="lifecycle_state" let-row>
          <base-status [tone]="tones[row.lifecycle_state]" [label]="say('states.' + row.lifecycle_state)" />
          @if (row.state_reason && row.lifecycle_state !== 'active') { <small class="cell-muted">{{ why(row.state_reason) }}</small> }
        </ng-template>
        <ng-template [baseRowActions]="found.value()" let-row>
          @if (row.lifecycle_state !== 'revoked') {
            <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
              <a role="menuitem" routerLink="/xrm/admin/security/users" [queryParams]="{ id: row.id }">{{ 'agentPrincipals.access' | translate }}</a>
              @if (row.lifecycle_state === 'active') { <button type="button" role="menuitem" data-key (click)="makeKey(row)">{{ 'agentPrincipals.key' | translate }}</button> }
              <button type="button" role="menuitem" data-hand-over (click)="askWho(row)">{{ 'agentPrincipals.handOver' | translate }}</button>
              <hr role="separator" />
              @for (one of moves[row.lifecycle_state]; track one) { <button type="button" role="menuitem" [class.danger]="one === 'revoke'" [attr.data-move]="one" (click)="ask(row, one)">{{ 'agentPrincipals.move.' + one | translate }}</button> }
            </base-menu>
          }
        </ng-template>
        <button emptyAction type="button" class="btn btn-primary" data-new (click)="start()">{{ 'agentPrincipals.add' | translate }}</button>
      </base-data-table>
    </section>

    @switch (panel()) {
      @case ('new') {
        <base-modal side testId="agent-new" [open]="true" [heading]="'agentPrincipals.add' | translate" (closed)="close()">
          <form id="agent-new-form" class="field-stack" (submit)="$event.preventDefault(); create()">
            <base-outcome [work]="work" />
            <label class="field"><span>{{ 'agentPrincipals.name' | translate }}</span><input type="text" required maxlength="200" data-name [value]="name()" (input)="name.set($any($event.target).value)" /></label>
            <div class="field">
              <label for="agent-sponsor">{{ 'agentPrincipals.sponsor' | translate }}</label>
              <xrm-record-picker inputId="agent-sponsor" testId="agent-sponsor" required [(value)]="sponsor" />
              <p class="hint">{{ 'agentPrincipals.sponsorHint' | translate }}</p>
            </div>
            <div class="field">
              <label for="agent-types">{{ 'agentPrincipals.types' | translate }}</label>
              <xrm-types-picker inputId="agent-types" testId="agent-types" [(names)]="types" />
              <p class="hint">{{ 'agentPrincipals.typesHint' | translate }}</p>
            </div>
          </form>
          <ng-container modalActions>
            <button type="button" class="btn" (click)="close()">{{ 'work.keep' | translate }}</button>
            <button type="submit" form="agent-new-form" class="btn btn-primary" data-save [disabled]="work.busy() || !name().trim() || !sponsor()">{{ 'agentPrincipals.add' | translate }}</button>
          </ng-container>
        </base-modal>
      }
      @case ('who') {
        <base-modal testId="agent-who" [open]="true" [heading]="say('handOverTitle', { name: about()?.name ?? '' })" [lead]="'agentPrincipals.sponsorHint' | translate" (closed)="close()">
          <form id="agent-who-form" class="field-stack" (submit)="$event.preventDefault(); handOver()">
            <base-outcome [work]="work" />
            <div class="field"><label for="agent-who">{{ 'agentPrincipals.sponsor' | translate }}</label><xrm-record-picker inputId="agent-who" testId="agent-who-person" required [(value)]="sponsor" /></div>
          </form>
          <ng-container modalActions>
            <button type="button" class="btn" (click)="close()">{{ 'work.keep' | translate }}</button>
            <button type="submit" form="agent-who-form" class="btn btn-primary" data-save [disabled]="work.busy() || !sponsor() || sponsor() === about()?.sponsor_user_ref">{{ 'agentPrincipals.save' | translate }}</button>
          </ng-container>
        </base-modal>
      }
      @case ('move') {
        <xrm-ai-ask-reason [heading]="say('ask.' + moving(), { name: about()?.name ?? '' })" [lead]="say('askText.' + moving())" [confirm]="say('move.' + moving())" [danger]="moving() !== 'resume'" [work]="work" (confirmed)="move($event)" (closed)="close()" />
      }
    }
    @if (made(); as key) { <base-secret-once [heading]="say('keyTitle', { name: key.of })" [parts]="[{ name: say('keyId'), value: key.public_key }, { name: say('keySecret'), value: key.secret }]" (closed)="made.set(null)" /> }
  `,
})
export class AgentPrincipalsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly auth = inject(AuthService);
  private readonly people = inject(RecordNames);
  private readonly typeNames = inject(EntityNames);

  protected readonly tones = TONES;
  protected readonly moves = MOVES;
  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<AgentPrincipal>(AGENTS));
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<AgentPrincipal>[]>(() => [
    { key: 'name', label: this.say('name') },
    { key: 'sponsor_user_ref', label: this.say('sponsor'), value: row => this.people.record(PERSON, row.sponsor_user_ref) ?? '' },
    { key: 'entity_scope', label: this.say('works'), value: row => inRow((row.entity_scope ?? []).map(type => this.typeNames.label(type)), this.lang) || this.say('everything') },
    { key: 'lifecycle_state', label: this.say('state'), kind: 'status', value: row => this.say(`states.${row.lifecycle_state}`) },
    { key: 'created_at', label: this.say('since'), kind: 'day' },
  ]);

  /** Which dialog is open, and about which agent. */
  protected readonly panel = signal<'new' | 'who' | 'move' | null>(null);
  protected readonly about = signal<AgentPrincipal | null>(null);
  protected readonly moving = signal<Move>('pause');
  protected readonly name = signal('');
  protected readonly sponsor = signal<string | null>(null);
  protected readonly types = signal<string[]>([]);
  /** The key just made: on the screen until the dialog closes, and nowhere after that. */
  protected readonly made = signal<IssuedKey & { of: string } | null>(null);

  protected say(key: string, values?: Record<string, string>): string { return this.lang.translate(`agentPrincipals.${key}`, values); }
  protected why(reason: string): string { return OWN_REASONS.includes(reason) ? this.say(`reasons.${reason}`) : reason; }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected close(): void { this.panel.set(null); }

  protected start(): void {
    this.name.set('');
    this.types.set([]);
    this.open('new', null, this.auth.userId() ?? null);
  }

  protected askWho(agent: AgentPrincipal): void { this.open('who', agent, agent.sponsor_user_ref); }

  protected ask(agent: AgentPrincipal, move: Move): void {
    this.moving.set(move);
    this.open('move', agent, null);
  }

  protected async create(): Promise<void> {
    const name = this.name().trim();
    const body = { name, sponsor: this.sponsor(), ...(this.types().length ? { entity_scope: this.types() } : {}) };
    if (await this.work.run(this.sdk.post(AGENTS, { body }), this.say('created', { name }))) this.close();
  }

  protected async handOver(): Promise<void> {
    const agent = this.about();
    if (agent && await this.work.run(this.sdk.put(`${this.at(agent)}/sponsor`, { body: { sponsor: this.sponsor() } }, { ifMatch: agent.row_version }), this.say('handedOver'), this.say('stale'))) this.close();
  }

  protected async move(reason: string): Promise<void> {
    const agent = this.about();
    const move = this.moving();
    if (!agent) return;
    if (await this.work.run(this.sdk.post(`${this.at(agent)}/${move}`, { body: reason ? { reason } : {} }, { ifMatch: agent.row_version }), this.say(`moved.${move}`, { name: agent.name }), this.say('stale'))) this.close();
  }

  protected async makeKey(agent: AgentPrincipal): Promise<void> {
    const got = await this.work.run(this.sdk.post<IssuedKey>(`${this.at(agent)}/keys`, { body: { name: agent.name } }), undefined, this.say('stale'));
    if (got) this.made.set({ of: agent.name, public_key: got.answer.public_key, secret: got.answer.secret });
  }

  private at(agent: AgentPrincipal): string { return `${AGENTS}/${encodeURIComponent(agent.id)}`; }

  private open(panel: 'new' | 'who' | 'move', agent: AgentPrincipal | null, sponsor: string | null): void {
    this.work.clear();
    this.about.set(agent);
    this.sponsor.set(sponsor);
    this.panel.set(panel);
  }
}
