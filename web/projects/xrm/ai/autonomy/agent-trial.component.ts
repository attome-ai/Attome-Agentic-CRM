import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldNames, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent, actionWords } from '@attome/xrm/core/shipped-names';
import { switchMap } from 'rxjs';

/** `trial::ActionAgreement`. */
export interface ActionAgreement {
  action_id: string;
  same: number;
  different: number;
  none: number;
  pending: number;
}

/** `trial::DifferentDecision`: what the agent would have done where a person did something else. */
export interface DifferentDecision {
  id: string;
  action_id: string;
  args: unknown;
  target_entity: string | null;
  target_record_id: string | null;
  created_at: string;
}

/** `trial::TrialReport`. */
export interface TrialReport {
  same: number;
  different: number;
  none: number;
  pending: number;
  /** 0 to 1; `null` before anything was compared. */
  agreement: number | null;
  per_action: ActionAgreement[];
  different_sample: DifferentDecision[];
  /** Going live needs this many compared steps. */
  min_compared: number;
}

/** What an agent in testing would have done, beside what people did, and the step to let it act for real. */
@Component({
  selector: 'xrm-ai-agent-trial',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, MomentPipe, OutcomeComponent, RecordNameComponent, TranslatePipe],
  template: `
    <p class="muted">{{ 'aiTrial.lead' | translate }}</p>
    <base-outcome [work]="work" />
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
    @else if (found.value(); as report) {
      @if (tried()) {
        <div class="figures" data-figures>
          <div class="figure"><span class="figure-name">{{ 'aiTrial.agreement' | translate }}</span><span class="figure-value">{{ report.agreement === null ? '—' : format.percent(report.agreement) }}</span></div>
          @for (one of counts; track one) { <div class="figure"><span class="figure-name">{{ 'aiTrial.' + one | translate }}</span><span class="figure-value">{{ format.number(report[one]) }}</span></div> }
        </div>
        <base-data-table testId="trial-actions" rowKey="action_id" sort="action_id" [columns]="columns()" [rows]="report.per_action" [label]="'aiTrial.perAction' | translate" [emptyHeading]="'aiTrial.nothing' | translate" />

        @if (report.different_sample.length) {
          <section class="card" data-different>
            <div class="section-header"><h2>{{ 'aiTrial.differentTitle' | translate }}</h2></div>
            <ul class="row-list">
              @for (one of report.different_sample; track one.id) {
                <li><span class="row-text">
                  <strong>{{ words(one.action_id) }}@if (one.target_entity && one.target_record_id) {: <xrm-record-name link [entity]="one.target_entity" [id]="one.target_record_id" />}</strong>
                  <span class="row-note">{{ one.created_at | moment }}@if (wanted(one); as values) { · {{ values }} }</span>
                </span></li>
              }
            </ul>
          </section>
        }

        <section class="card">
          <div class="section-header"><h2>{{ 'aiTrial.goLiveTitle' | translate }}</h2></div>
          <form class="btn-row live" (submit)="$event.preventDefault(); goLive()">
            <label class="field"><span>{{ 'aiTrial.minAgreement' | translate }}</span><input type="number" min="0" max="100" step="1" inputmode="numeric" data-least [value]="least()" (input)="least.set(+$any($event.target).value)" /></label>
            <button type="submit" class="btn" data-go-live [disabled]="work.busy() || !enough()">{{ 'aiTrial.goLive' | translate }}</button>
          </form>
          @if (!enough()) { <p class="hint" data-need>{{ 'aiTrial.need' | translate: { min: format.number(report.min_compared), n: format.number(report.same + report.different) } }}</p> }
        </section>
      } @else {
        <base-message kind="empty" icon="las la-stopwatch" [heading]="'aiTrial.nothing' | translate" [text]="'aiTrial.nothingText' | translate" />
      }
    } @else { <base-message kind="loading" [rows]="3" /> }
  `,
  styles: 'p { margin: 0; } .live { align-items: end; } .live + .hint { margin-block-start: .5rem; }',
  host: { class: 'page-stack' },
})
export class AiAgentTrialComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly fields = inject(FieldNames);
  private readonly values = inject(FieldText);
  protected readonly format = inject(LocalFormat);

  readonly agentId = input.required<string>();

  protected readonly words = actionWords;
  protected readonly counts = ['same', 'different', 'none', 'pending'] as const;
  private readonly root = computed(() => `/api/v1/admin/ai/agents/${encodeURIComponent(this.agentId())}`);
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ root: this.root(), turn: this.turn() }), ({ root }) => this.sdk.get<TrialReport>(`${root}/trial-report`));
  protected readonly work = pageWork(() => this.reload());

  /** The share of steps that must be the same before it goes live, in percent. */
  protected readonly least = signal(90);
  protected readonly tried = computed(() => { const all = this.found.value(); return !!all && all.same + all.different + all.none + all.pending > 0; });
  protected readonly enough = computed(() => { const all = this.found.value(); return !!all && all.same + all.different >= all.min_compared; });

  protected readonly columns = computed<DataColumn<ActionAgreement>[]>(() => [
    { key: 'action_id', label: this.say('action'), value: row => actionWords(row.action_id) },
    ...this.counts.map((key): DataColumn<ActionAgreement> => ({ key, label: this.say(key), kind: 'number', wideOnly: key === 'none' || key === 'pending' })),
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** What it would have written: "Priority: High, Due date: 1 Apr 2027". */
  protected wanted(one: DifferentDecision): string {
    const args = (one.args ?? {}) as { values?: Record<string, unknown>; to?: unknown };
    const entity = one.target_entity ?? '';
    return this.format.list(Object.entries({ ...args.values, ...(args.to === undefined ? {} : { status: args.to }) }).map(([name, value]) => {
      const field = this.fields.field(entity, name);
      return `${this.fields.of(entity, name)}: ${this.values.of(value, field ? fieldShape(field) : { name }) || '—'}`;
    }));
  }

  /** The agent is an ordinary record: its version comes with it, so a change by somebody else is not written over. */
  protected async goLive(): Promise<void> {
    if (!this.enough() || !(await this.dialogs.confirm({ title: this.say('askLive'), message: this.say('askLiveText'), confirmText: this.say('goLive') }))) return;
    const agent = this.sdk.get<{ row_version: number }>(`/api/v1/ai_agent/${encodeURIComponent(this.agentId())}`);
    await this.work.run(agent.pipe(switchMap(({ row_version }) => this.sdk.post(`${this.root()}/go-live`, { body: { row_version, min_agreement: this.least() / 100 } }))), this.say('live'));
  }

  private say(key: string): string { return this.lang.translate(`aiTrial.${key}`); }
}
