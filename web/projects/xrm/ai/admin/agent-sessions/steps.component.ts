import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService } from '@attome/base';
import { type DataColumn, DataTableComponent, type Tone } from '@attome/base/ui';
import { humanise } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { actionWords } from '@attome/xrm/core/shipped-names';

import { AdminAiService, type AgentTraceStep } from '../../services/admin-ai.service';

const TONES: Record<string, Tone> = { completed: 'good', executed: 'good', requires_approval: 'warning', approval_requested: 'warning', claimed: 'neutral' };

/** The steps an agent took in one session, the first one first. */
@Component({
  selector: 'xrm-session-steps',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent],
  template: `<base-data-table testId="session-steps" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="say('steps')" [emptyHeading]="say('noSteps')" />`,
})
export class SessionStepsComponent {
  private readonly service = inject(AdminAiService);
  private readonly lang = inject(LangService);

  readonly session = input.required<string>();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.session(), turn: this.turn() }), ({ id }) => this.service.sessionTrace(id));
  protected readonly columns = computed<DataColumn<AgentTraceStep>[]>(() => [
    { key: 'action_id', label: this.say('step'), value: row => actionWords(row.action_id), sortable: false },
    // Whatever is not known here was refused, for the reason its code gives.
    { key: 'outcome', label: this.say('result'), kind: 'status', value: row => this.result(row.outcome), tone: row => TONES[row.outcome] ?? 'danger', sortable: false },
    { key: 'created_at', label: this.say('at'), kind: 'moment', sortable: false },
  ]);

  protected say(key: string): string { return this.lang.translate(`agentSessions.${key}`); }
  private result(outcome: string): string { return outcome in TONES || outcome === 'failed' ? this.say(`results.${outcome}`) : humanise(outcome); }
}
