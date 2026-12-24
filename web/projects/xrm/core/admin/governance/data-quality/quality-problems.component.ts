import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { AuthService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, RowActionsDirective, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';

import { DueDayComponent } from '../due-day.component';
import { DataQualityService, PROBLEM_KINDS, PROBLEM_STATES, type ProblemState, type ProblemsWanted, type QualityProblem, WAITING } from './data-quality.service';
import { ProblemMenuComponent } from './problem-menu.component';
import { QualityWords } from './quality-words';

const PAGE = 50;
/** What the list shows: what waits for somebody, one state, or everything. */
const SHOWS = ['waiting', ...PROBLEM_STATES, 'all'] as const;

/** Which records have something wrong with them, who looks after it and until when. */
@Component({
  selector: 'xrm-quality-problems',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, DueDayComponent, ProblemMenuComponent, RecordNameComponent, RowActionsDirective, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="quality-problems" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()"
                     [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [label]="'dataQuality.tab.problems' | translate" [emptyHeading]="(narrow() ? 'dataQuality.noneMatch' : 'dataQuality.noProblems') | translate" [emptyText]="narrow() ? '' : ('dataQuality.noProblemsText' | translate)">
      <select tableFilter data-show [attr.aria-label]="'dataQuality.stateLabel' | translate" (change)="set({ state: $any($event.target).value })">
        @for (one of shows; track one) { <option [value]="one" [selected]="one === show()">{{ (one === 'waiting' || one === 'all' ? 'dataQuality.show.' : 'dataQuality.state.') + one | translate }}</option> }
      </select>
      <select tableFilter data-kind [attr.aria-label]="'dataQuality.problem.label' | translate" (change)="set({ kind: $any($event.target).value })">
        <option value="" [selected]="!wanted()">{{ 'dataQuality.show.everyKind' | translate }}</option>
        @for (one of kinds; track one) { <option [value]="one" [selected]="one === wanted()">{{ 'dataQuality.show.' + one | translate }}</option> }
      </select>
      <label tableFilter class="checkbox-row"><input type="checkbox" data-mine [checked]="mine()" (change)="set({ mine: $any($event.target).checked ? '1' : null })" />{{ 'dataQuality.show.mine' | translate }}</label>
      <ng-template [baseCell]="found.value()?.items" column="record_id" let-row>
        <span class="cell-body"><xrm-record-name [entity]="row.entity_logicalname" [id]="row.record_id" link />@if (!type()) { <span class="cell-muted">{{ words.type(row.entity_logicalname) }}</span> }</span>
      </ng-template>
      <ng-template [baseCell]="found.value()?.items" column="dimension" let-row>
        @if (row.field_logicalname) { {{ words.missing(row.entity_logicalname, row.field_logicalname) }} }
        @else if (row.related_record_id) { {{ 'dataQuality.problem.twiceWith' | translate }}&ngsp;<xrm-record-name [entity]="row.entity_logicalname" [id]="row.related_record_id" link /> }
        @else { {{ 'dataQuality.problem.twice' | translate }} }
      </ng-template>
      <ng-template [baseCell]="found.value()?.items" column="owner_id" let-row><xrm-record-name [id]="row.owner_id" /></ng-template>
      <ng-template [baseCell]="found.value()?.items" column="due_at" let-row><xrm-due-day [at]="row.due_at" [done]="!waits(row.status)" /></ng-template>
      <ng-template [baseCell]="found.value()?.items" column="status" let-row>
        <span class="cell-body"><base-status [label]="words.state(row.status)" [tone]="words.tone(row.status)" />@if (row.accepted_reason; as why) { <span class="cell-muted" dir="auto">{{ why }}</span> }</span>
      </ng-template>
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        <xrm-problem-menu [problem]="row.id" [state]="row.status" [what]="inWords(row)" (moved)="moved($event)" (refused)="refused($event)" />
      </ng-template>
    </base-data-table>
  `,
})
export class QualityProblemsComponent {
  private readonly service = inject(DataQualityService);
  private readonly names = inject(RecordNames);
  private readonly me = inject(AuthService);
  protected readonly words = inject(QualityWords);

  /** The only record type to show. */
  readonly type = input.required<string | null>();
  readonly state = input<string>();
  readonly kind = input<string>();
  /** Only what the person who looks has to do. */
  readonly mine = input(false);
  /** The list should show other problems. */
  readonly narrowed = output<Record<string, string | null>>();
  /** One of them stands somewhere else now. */
  readonly changed = output();

  protected readonly size = PAGE;
  protected readonly shows = SHOWS;
  protected readonly kinds = PROBLEM_KINDS;
  protected readonly show = computed(() => SHOWS.find(one => one === this.state()) ?? 'waiting');
  protected readonly wanted = computed(() => PROBLEM_KINDS.find(one => one === this.kind()) ?? null);
  protected readonly narrow = computed(() => this.show() !== 'waiting' || !!this.wanted() || this.mine());

  private readonly question = computed<ProblemsWanted>(() => {
    const show = this.show();
    return { entity: this.type(), states: show === 'waiting' ? WAITING : show === 'all' ? [] : [show], kind: this.wanted(), owner: this.mine() ? this.me.userId() : null };
  });
  protected readonly page = linkedSignal({ source: this.question, computation: () => 1 });
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ wanted: this.question(), page: this.page(), turn: this.turn() }), ({ wanted, page }) => this.service.problems(wanted, page, PAGE));

  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<QualityProblem>[]>(() => [
    { key: 'record_id', label: this.words.say('record') },
    { key: 'dimension', label: this.words.say('problem.label') },
    { key: 'owner_id', label: this.words.say('assigned'), wideOnly: true },
    { key: 'due_at', label: this.words.say('due') },
    { key: 'status', label: this.words.say('stateLabel') },
  ]);

  protected waits(state: ProblemState): boolean { return WAITING.includes(state); }

  protected set(change: Record<string, string | null>): void {
    this.done.set(null);
    this.failed.set(null);
    this.narrowed.emit(Object.fromEntries(Object.entries(change).map(([key, value]) => [key, value && value !== 'waiting' ? value : null])));
  }

  /** "Email is empty (Acme)", over the question why it stays so. */
  protected inWords(row: QualityProblem): string {
    const what = row.field_logicalname ? this.words.missing(row.entity_logicalname, row.field_logicalname) : this.words.say('problem.twice');
    const name = this.names.record(row.entity_logicalname, row.record_id);
    return name ? this.words.say('problem.of', { problem: what, record: name }) : what;
  }

  protected moved(state: ProblemState): void {
    this.failed.set(null);
    this.done.set(this.words.say(`moved.${state}`));
    this.reload();
    this.changed.emit();
  }

  protected refused(text: string): void {
    this.done.set(null);
    this.failed.set(text);
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }
}
