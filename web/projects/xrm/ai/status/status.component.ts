import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DayPipe, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { SwitchWords, type ScopeSwitch } from '../switches/switch-words';
import { AiConversationsComponent } from './conversations.component';

/** `ai_status::ModelCard`. */
interface ModelCard {
  id: string;
  name: string | null;
  version: string | null;
  approval_status: string | null;
  context_window: number | null;
  max_output_tokens: number | null;
  knowledge_cutoff: string | null;
  description: string | null;
}

/** `GET /api/v1/admin/ai/status` (`ai_status::AiStatus`). */
export interface AiStatus {
  generation_model: string;
  model_approved: boolean;
  model_cards: ModelCard[];
  switched_off: number;
  timeline: Omit<ScopeSwitch, 'changed_by'>[];
}

/** One word for the whole of it. */
export function overall(status: Pick<AiStatus, 'generation_model' | 'model_approved' | 'switched_off'>): 'down' | 'degraded' | 'up' {
  if (!status.generation_model || !status.model_approved) return 'down';
  return status.switched_off > 0 ? 'degraded' : 'up';
}

const TONES = { up: 'good', degraded: 'warning', down: 'danger' } as const;

/** Whether AI works here: the model that answers, how conversations end, and what is switched off. */
@Component({
  selector: 'xrm-ai-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiConversationsComponent, DataTableComponent, DayPipe, MessageComponent, PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe],
  providers: [SwitchWords],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiStatus.title' | translate" [lead]="'aiStatus.lead' | translate">
        @if (state(); as now) { <base-status titleNote data-state [tone]="tones[now]" [label]="'aiStatus.states.' + now | translate" /> }
      </base-page-header>
      @if (found.value(); as status) {
        <section class="card" data-model>
          <div class="section-header"><h2>{{ 'aiStatus.model' | translate }}</h2><a class="btn-link" routerLink="/xrm/entity/ai_model/list">{{ 'aiStatus.models' | translate }}</a></div>
          @if (card(); as model) {
            <dl class="facts">
              <dt>{{ 'aiStatus.name' | translate }}</dt>
              <dd><a routerLink="/xrm/entity/ai_model/form" [queryParams]="{ id: model.id }">{{ model.name || status.generation_model }}</a>&ngsp;<span class="muted">{{ model.version }}</span></dd>
              <dt>{{ 'aiStatus.state' | translate }}</dt>
              <dd><base-status [tone]="status.model_approved ? 'good' : 'danger'" [label]="(status.model_approved ? 'aiStatus.approved' : 'aiStatus.notApproved') | translate" /></dd>
              @if (model.context_window) { <dt>{{ 'aiStatus.reads' | translate }}</dt><dd>{{ tokens(model.context_window) }}</dd> }
              @if (model.max_output_tokens) { <dt>{{ 'aiStatus.writes' | translate }}</dt><dd>{{ tokens(model.max_output_tokens) }}</dd> }
              @if (model.knowledge_cutoff) { <dt>{{ 'aiStatus.cutoff' | translate }}</dt><dd>{{ model.knowledge_cutoff | day }}</dd> }
              @if (model.description) { <dt>{{ 'aiStatus.about' | translate }}</dt><dd dir="auto">{{ model.description }}</dd> }
            </dl>
          } @else {
            <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ status.generation_model ? ('aiStatus.unlisted' | translate: { model: status.generation_model }) : ('aiStatus.noModel' | translate) }}</p>
          }
        </section>
        <xrm-ai-conversations />
        <h2>{{ 'aiStatus.off' | translate }}</h2>
        <base-data-table testId="switched-off" rowKey="scope_key" [columns]="columns()" [rows]="off()" [label]="'aiStatus.off' | translate"
                         [emptyHeading]="'aiStatus.offNone' | translate" [emptyText]="'aiStatus.offNoneText' | translate" />
        <p><a class="btn-link" routerLink="/xrm/ai/switches">{{ 'aiStatus.switches' | translate }}</a></p>
      } @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else { <base-message kind="loading" /> }
    </section>
  `,
  styles: 'p { margin: 0; }',
})
export class AiStatusComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(SwitchWords);

  protected readonly tones = TONES;
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.sdk.get<AiStatus>('/api/v1/admin/ai/status'));
  protected readonly state = computed(() => { const status = this.found.value(); return status && overall(status); });
  protected readonly card = computed(() => this.found.value()?.model_cards.at(0) ?? null);
  /** What is off now; the server lists the latest switches, those that are on again among them. */
  protected readonly off = computed(() => this.found.value()?.timeline.filter(one => !one.enabled) ?? null);
  protected readonly columns = computed<DataColumn<Omit<ScopeSwitch, 'changed_by'>>[]>(() => [
    { key: 'what', label: this.words.say('what'), value: row => this.words.what(row), note: row => this.words.kind(row.scope_kind) },
    { key: 'why', label: this.words.say('why'), value: row => this.words.why(row) },
    { key: 'changed_at', label: this.words.say('when'), kind: 'moment' },
  ]);

  protected tokens(count: number): string { return this.lang.translate('aiStatus.tokens', { n: this.format.number(count) }); }
}
