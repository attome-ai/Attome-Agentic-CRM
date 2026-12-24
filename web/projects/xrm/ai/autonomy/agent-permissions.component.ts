import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { AgoPipe, LangService, LocalFormat, SdkService, TranslatePipe, compareText } from '@attome/base';
import { type DataColumn, DataTableComponent, OutcomeComponent, StatusComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, actionWords } from '@attome/xrm/core/shipped-names';

type Answer = 'allowed' | 'refused' | 'needs_approval';

/** `permission_test::Failure`: a step that was not treated as it must be. */
export interface PermissionFailure {
  action_id: string;
  entity: string | null;
  expect: Answer;
  got: Answer;
  reason: string;
}

/** `permission_test::Report`. */
export interface PermissionReport {
  run_id: string;
  agent_ref: string;
  passed: boolean;
  cases: number;
  failures: PermissionFailure[];
  failures_truncated: boolean;
  over_restricted: number;
  summary: { cannot_do: string[]; unreadable_entities: string[]; needs_approval: string[] };
}

/** `permission_test::PermissionTestRun`. */
export interface PermissionTestRun {
  id: string;
  passed: boolean;
  cases: number;
  created_at: string;
}

/** The server's reasons (`permission_test.rs`) and their words here. */
export const REASONS: Record<string, string> = {
  'not in the allow-list': 'notListed',
  "above the policy's risk ceiling": 'tooMuch',
  'the owner lacks a privilege it needs': 'lacks',
  'the owner cannot read this entity': 'cannotRead',
  consequential: 'forGood',
};

/** Tries every action without doing it, and shows what the agent may do, what it may not, and where a person has to agree. */
@Component({
  selector: 'xrm-ai-agent-permissions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, DataTableComponent, OutcomeComponent, StatusComponent, TranslatePipe],
  template: `
    <p class="muted">{{ 'aiPermissions.lead' | translate }}</p>
    <base-outcome [work]="work" />
    <div class="btn-row">
      <button type="button" class="btn" data-run [disabled]="work.busy()" (click)="run()"><i class="las la-user-shield" aria-hidden="true"></i> {{ (work.busy() ? 'aiPermissions.running' : 'aiPermissions.run') | translate }}</button>
      @if (last(); as run) { <span data-last><base-status [tone]="run.passed ? 'good' : 'danger'" [label]="(run.passed ? 'aiPermissions.passed' : 'aiPermissions.failed') | translate" /> <span class="hint">{{ run.created_at | ago }}</span></span> }
      @else if (runs.value()) { <span class="hint" data-never>{{ 'aiPermissions.never' | translate }}</span> }
    </div>

    @if (report(); as all) {
      @if (all.failures.length) {
        <h2>{{ 'aiPermissions.faults' | translate }}</h2>
        <base-data-table testId="permission-faults" rowKey="key" [columns]="columns()" [rows]="faults()" [label]="'aiPermissions.faults' | translate" [emptyHeading]="'aiPermissions.nothing' | translate" />
        @if (all.failures_truncated) { <p class="hint">{{ 'aiPermissions.onlyFirst' | translate }}</p> }
      }
      @for (group of groups(); track group.key) {
        <details class="card" [attr.data-group]="group.key">
          <summary>{{ 'aiPermissions.' + group.key | translate }} <span class="count">{{ format.number(group.names.length) }}</span></summary>
          @if (group.names.length) { <ul class="chip-list">@for (name of group.names; track $index) { <li class="chip">{{ name }}</li> }</ul> }
          @else { <p class="muted">{{ 'aiPermissions.nothing' | translate }}</p> }
        </details>
      }
    }
  `,
  styles: 'p, h2 { margin: 0; } h2 { font-size: var(--text-section); } details > :last-child { margin-block-start: .75rem; }',
  host: { class: 'page-stack' },
})
export class AiAgentPermissionsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly types = inject(EntityNames);
  protected readonly format = inject(LocalFormat);

  readonly agentId = input.required<string>();

  private readonly root = computed(() => `/api/v1/admin/ai/agents/${encodeURIComponent(this.agentId())}`);
  private readonly turn = signal(0);
  protected readonly runs = answerTo(() => ({ root: this.root(), turn: this.turn() }), ({ root }) => this.sdk.get<{ items: PermissionTestRun[] }>(`${root}/permission-tests`, { query: { page: '1', page_size: '1' } }));
  protected readonly last = computed(() => this.runs.value()?.items[0] ?? null);
  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));
  protected readonly report = signal<PermissionReport | null>(null);

  protected readonly faults = computed(() => (this.report()?.failures ?? []).map((one, at) => ({ ...one, key: String(at) })));
  protected readonly columns = computed<DataColumn<PermissionFailure & { key: string }>[]>(() => [
    { key: 'action_id', label: this.say('action'), value: row => actionWords(row.action_id) },
    { key: 'entity', label: this.say('type'), value: row => (row.entity ? this.types.label(row.entity) : '') },
    { key: 'expect', label: this.say('should'), value: row => this.say(`answers.${row.expect}`) },
    { key: 'got', label: this.say('is'), kind: 'status', value: row => this.say(`answers.${row.got}`), tone: () => 'danger' },
    { key: 'reason', label: this.say('why'), value: row => (REASONS[row.reason] ? this.say(`reasons.${REASONS[row.reason]}`) : row.reason), wideOnly: true },
  ]);

  protected readonly groups = computed(() => {
    const summary = this.report()?.summary;
    if (!summary) return [];
    const inOrder = (names: string[]) => names.sort(compareText);
    return [
      { key: 'approval', names: inOrder(summary.needs_approval.map(actionWords)) },
      { key: 'cannot', names: inOrder(summary.cannot_do.map(actionWords)) },
      { key: 'cannotRead', names: inOrder(summary.unreadable_entities.map(entity => this.types.label(entity))) },
    ];
  });

  protected async run(): Promise<void> {
    const done = await this.work.run(this.sdk.post<PermissionReport>(`${this.root()}/permission-test`, { body: {} }));
    if (done) this.report.set(done.answer);
  }

  private say(key: string): string { return this.lang.translate(`aiPermissions.${key}`); }
}
