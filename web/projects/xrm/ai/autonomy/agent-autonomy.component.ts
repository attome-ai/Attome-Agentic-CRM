import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { CurrencyService, LangService, LocalFormat, type Page, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { actionWords } from '@attome/xrm/core/shipped-names';

import { riskWords } from '../words';

/** `autonomy::AutonomyLevel`, lowest first. */
export const AUTONOMY_LEVELS = ['suggest', 'ask_first', 'act_on_review', 'act_with_undo', 'act_and_report', 'automatic'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** `autonomy::AutonomyRow`: a level somebody set, with its limits. */
export interface AutonomyRow {
  id: string;
  level: number;
  undo_seconds: number;
  daily_limit: number | null;
  money_cap_minor: number | null;
  currency: string | null;
  owned_records_only: boolean;
  hours_start: number | null;
  hours_end: number | null;
  time_zone: string | null;
  row_version: number;
}

/** `autonomy::AutonomyEntry`: one action, and how much the agent does on its own there. */
export interface AutonomyEntry {
  action_id: string;
  risk: 'Read' | 'Reversible' | 'Consequential';
  effect: string;
  default_level: AutonomyLevel;
  /** `null` = the usual rule. */
  level: AutonomyLevel | null;
  /** No level applies to it: it always asks. */
  locked: boolean;
  row: AutonomyRow | null;
}

/** `autonomy::AutonomyProposal`: a higher level the agent has earned in its trial. */
export interface AutonomyProposal {
  id: string;
  action_id: string;
  from_level: number | null;
  to_level: number;
  /** 0 to 1. */
  agreement: number;
  cases: number;
}

/** The codes levels are stored as (`AutonomyLevel::as_i16`). */
const LEVEL_BY_CODE: Record<number, AutonomyLevel> = { 0: 'suggest', 1: 'ask_first', 2: 'act_with_undo', 3: 'act_and_report', 4: 'automatic', 5: 'act_on_review' };
/** How long an action may wait before it is done, in seconds. */
const WAITS = [30, 60, 300, 900, 1_800, 3_600, 14_400, 86_400];

/** Whether an action that cannot be undone no longer asks at this level. */
export function raisesConsequential(entry: AutonomyEntry, level: AutonomyLevel): boolean {
  return entry.risk === 'Consequential' && AUTONOMY_LEVELS.indexOf(level) > AUTONOMY_LEVELS.indexOf('ask_first');
}

/** How much an agent does without asking, action by action, and within which limits. */
@Component({
  selector: 'xrm-ai-agent-autonomy',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, OutcomeComponent, RowActionsDirective, TranslatePipe],
  template: `
    <p class="muted">{{ 'aiAutonomy.lead' | translate }}</p>
    @if (!limiting()) { <base-outcome [work]="work" /> }

    @if (earned.value()?.items?.length) {
      <section class="card" data-proposals>
        <div class="section-header"><h2>{{ 'aiAutonomy.more.title' | translate }}</h2></div>
        <p class="hint">{{ 'aiAutonomy.more.text' | translate }}</p>
        <ul class="row-list">
          @for (one of earned.value()?.items; track one.id) {
            <li [attr.data-proposal]="one.id">
              <span class="row-text"><strong>{{ words(one.action_id) }}</strong><span class="row-note">{{ step(one) }}</span></span>
              <button type="button" class="btn btn-sm" data-leave [disabled]="work.busy()" (click)="decide(one, false)">{{ 'aiAutonomy.more.leave' | translate }}</button>
              <button type="button" class="btn btn-sm" data-allow [disabled]="work.busy()" (click)="decide(one, true)">{{ 'aiAutonomy.more.allow' | translate }}</button>
            </li>
          }
        </ul>
      </section>
    }

    <base-data-table testId="autonomy" rowKey="action_id" sort="action_id" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()" [label]="'aiAutonomy.tab' | translate" [emptyHeading]="'aiAutonomy.none' | translate">
      <ng-template [baseCell]="found.value()?.items" column="level" let-row>
        @if (row.locked) { <span class="muted" data-locked>{{ 'aiAutonomy.locked' | translate }}</span> }
        @else {
          <select [attr.aria-label]="words(row.action_id)" [attr.data-level]="row.action_id" [disabled]="work.busy()" (change)="choose(row, $any($event.target))">
            <option value="" [selected]="!row.level">{{ 'aiAutonomy.usual' | translate: { level: say('levels.' + row.default_level) } }}</option>
            @for (one of levels; track one) { <option [value]="one" [selected]="row.level === one">{{ 'aiAutonomy.levels.' + one | translate }}</option> }
          </select>
        }
      </ng-template>
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        @if (row.row) { <button type="button" class="btn btn-sm" [attr.data-limits]="row.action_id" (click)="limit(row)">{{ 'aiAutonomy.changeLimits' | translate }}</button> }
      </ng-template>
    </base-data-table>

    @if (limiting(); as entry) {
      <base-modal testId="autonomy-limits" [open]="true" [heading]="'aiAutonomy.limitsOf' | translate: { action: words(entry.action_id) }" [lead]="'aiAutonomy.limitsLead' | translate" (closed)="limiting.set(null)">
        <form id="autonomy-limits-form" class="field-stack" (submit)="$event.preventDefault(); saveLimits(entry)">
          <base-outcome [work]="work" />
          @if (entry.level === 'act_with_undo') {
            <label class="field"><span>{{ 'aiAutonomy.wait' | translate }}</span>
              <select data-wait (change)="wait.set(+$any($event.target).value)">@for (one of waits(); track one) { <option [value]="one" [selected]="one === wait()">{{ time(one) }}</option> }</select>
            </label>
          }
          <label class="field"><span>{{ 'aiAutonomy.day' | translate }}</span><input type="number" min="1" step="1" inputmode="numeric" data-day [value]="day()" (input)="day.set($any($event.target).value)" /><span class="hint">{{ 'aiAutonomy.dayHint' | translate }}</span></label>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="limiting.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="autonomy-limits-form" class="btn btn-primary" data-save [disabled]="work.busy()">{{ 'aiAutonomy.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
  styles: 'p { margin: 0; } .hint { margin-block-end: .75rem; }',
  host: { class: 'page-stack' },
})
export class AiAgentAutonomyComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly currency = inject(CurrencyService);
  private readonly dialogs = inject(DialogService);

  readonly agentId = input.required<string>();

  protected readonly levels = AUTONOMY_LEVELS;
  protected readonly words = actionWords;
  private readonly root = computed(() => `/api/v1/admin/ai/agents/${encodeURIComponent(this.agentId())}/autonomy`);
  private readonly turn = signal(0);
  private readonly question = computed(() => ({ root: this.root(), turn: this.turn() }));
  protected readonly found = answerTo(this.question, ({ root }) => this.sdk.get<Page<AutonomyEntry>>(root));
  protected readonly earned = answerTo(this.question, ({ root }) => this.sdk.get<Page<AutonomyProposal>>(`${root}/proposals`));
  protected readonly work = pageWork(() => this.reload());

  /** The action whose limits are being changed, and what was typed. */
  protected readonly limiting = signal<AutonomyEntry | null>(null);
  protected readonly wait = signal(WAITS[0]);
  protected readonly day = signal('');
  /** One that was set through the API may be none of the usual ones. */
  protected readonly waits = computed(() => [...new Set([...WAITS, this.limiting()?.row?.undo_seconds ?? WAITS[0]])].sort((a, b) => a - b));

  protected readonly columns = computed<DataColumn<AutonomyEntry>[]>(() => [
    { key: 'action_id', label: this.say('action'), value: row => actionWords(row.action_id) },
    { key: 'risk', label: this.say('risk'), value: row => riskWords(this.lang, row.risk), choose: this.say('everyRisk'), wideOnly: true },
    { key: 'level', label: this.say('level'), value: row => (row.locked ? this.say('locked') : this.say(`levels.${row.level ?? row.default_level}`)), sortable: false },
    { key: 'limits', label: this.say('limits'), value: row => this.limits(row), sortable: false, wideOnly: true },
  ]);

  protected say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`aiAutonomy.${key}`, values); }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** 300 → "5 minutes". */
  protected time(seconds: number): string {
    const [value, unit] = seconds % 3_600 === 0 ? [seconds / 3_600, 'hour'] : seconds % 60 === 0 ? [seconds / 60, 'minute'] : [seconds, 'second'];
    return this.format.number(value, { style: 'unit', unit, unitDisplay: 'long' });
  }

  /** What keeps an action within bounds; beyond them the agent asks first. */
  private limits(entry: AutonomyEntry): string {
    const row = entry.row;
    if (!row) return '';
    const { decimals } = this.currency.info(row.currency);
    return this.format.list([
      entry.level === 'act_with_undo' ? this.say('limit.wait', { time: this.time(row.undo_seconds) }) : '',
      row.daily_limit === null ? '' : this.say('limit.day', { n: this.format.number(row.daily_limit) }),
      row.money_cap_minor === null ? '' : this.say('limit.money', { amount: this.format.money(row.money_cap_minor / 10 ** decimals, row.currency) }),
      row.owned_records_only ? this.say('limit.own') : '',
      row.hours_start === null || row.hours_end === null ? '' : this.say('limit.hours', { from: this.format.clock(row.hours_start * 60), to: this.format.clock(row.hours_end * 60) }),
    ].filter(Boolean));
  }

  /** "Asks first → Does it. The same as a person in 99% of 240 cases." */
  protected step(one: AutonomyProposal): string {
    const from = one.from_level === null ? this.say('more.usual') : this.say(`levels.${LEVEL_BY_CODE[one.from_level]}`);
    return this.say('more.step', { from, to: this.say(`levels.${LEVEL_BY_CODE[one.to_level]}`), share: this.format.percent(one.agreement), n: this.format.number(one.cases) });
  }

  protected async decide(one: AutonomyProposal, allow: boolean): Promise<void> {
    await this.work.run(this.sdk.post(`/api/v1/admin/ai/autonomy/proposals/${encodeURIComponent(one.id)}/${allow ? 'accept' : 'reject'}`, { body: {} }), this.say(allow ? 'more.allowed' : 'more.left'));
  }

  /** A choice counts once the server has taken it; letting the agent do for good what it asked for until now asks first. */
  protected async choose(entry: AutonomyEntry, field: HTMLSelectElement): Promise<void> {
    const level = AUTONOMY_LEVELS.find(one => one === field.value);
    field.value = entry.level ?? '';
    if (!level) {
      await this.work.run(this.sdk.delete(this.at(entry)), this.say('saved'));
      return;
    }
    const raised = raisesConsequential(entry, level) && !raisesConsequential(entry, entry.level ?? entry.default_level);
    if (raised && !(await this.dialogs.confirm({ title: this.say('askRaise', { action: actionWords(entry.action_id) }), message: this.say('askRaiseText'), confirmText: this.say('raise'), variant: 'danger' }))) return;
    await this.save(entry, level);
  }

  protected limit(entry: AutonomyEntry): void {
    this.work.clear();
    this.wait.set(entry.row?.undo_seconds ?? WAITS[0]);
    this.day.set(entry.row?.daily_limit ? String(entry.row.daily_limit) : '');
    this.limiting.set(entry);
  }

  protected async saveLimits(entry: AutonomyEntry): Promise<void> {
    if (!entry.level) return;
    if (await this.save(entry, entry.level, { undo_seconds: this.wait(), daily_limit: Number(this.day()) || null })) this.limiting.set(null);
  }

  /** Saves the level; the limits it has stay as they are, unless they are given. */
  private save(entry: AutonomyEntry, level: AutonomyLevel, limits: Partial<AutonomyRow> = {}): Promise<unknown> {
    const { undo_seconds = null, daily_limit = null, money_cap_minor = null, currency = null, owned_records_only = false, hours_start = null, hours_end = null, time_zone = null, row_version = null } = entry.row ?? {};
    return this.work.run(this.sdk.put(this.at(entry), { body: { undo_seconds, daily_limit, money_cap_minor, currency, owned_records_only, hours_start, hours_end, time_zone, row_version, ...limits, level } }), this.say('saved'));
  }

  private at(entry: AutonomyEntry): string { return `${this.root()}/${encodeURIComponent(entry.action_id)}`; }
}
