import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { ApprovalWords, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

/** One person who decides (`approval_metrics`). */
export interface Approver {
  approver_id: string;
  decisions: number;
  approved: number;
  median_seconds: number | null;
  /** They approve nearly everything, and at once. */
  warning: boolean;
}

/** One kind of request that waits. */
interface Waiting {
  action_type: string;
  pending: number;
  oldest: string | null;
}

/** `approval_metrics::ApprovalMetrics`. */
export interface ApprovalMetrics {
  days: number;
  approvers: Approver[];
  backlog: Waiting[];
  rejection_words: { word: string; count: number }[];
}

const PERIODS = [7, 30, 90] as const;

/** How approvals go: who decides and how quickly, what waits, and why people say no. */
@Component({
  selector: 'xrm-ai-approval-figures',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, RouterLink, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header">
      <h2>{{ 'aiGovernance.approvers' | translate }}</h2>
      <div class="seg" role="group" [attr.aria-label]="'aiGovernance.period' | translate">
        @for (one of periods; track one) { <button type="button" [attr.data-days]="one" [attr.aria-pressed]="days() === one" (click)="days.set(one)">{{ 'aiGovernance.days' | translate: { days: one } }}</button> }
      </div>
    </div>
    <base-data-table testId="approvers" rowKey="approver_id" [columns]="columns()" [rows]="found.value()?.approvers" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'aiGovernance.approvers' | translate" [emptyHeading]="'aiGovernance.noDecisions' | translate">
      <ng-template [baseCell]="found.value()?.approvers" column="warning" let-row>@if (row.warning) { <base-status tone="warning" [label]="'aiGovernance.tooFast' | translate" /> }</ng-template>
    </base-data-table>
    @if (found.value(); as all) {
      <div class="section-header"><h2>{{ 'aiGovernance.waiting' | translate }}</h2><a class="btn-link" routerLink="/xrm/admin/approvals">{{ 'aiGovernance.openWaiting' | translate }}</a></div>
      <base-data-table testId="backlog" rowKey="action_type" [columns]="waiting()" [rows]="all.backlog" [label]="'aiGovernance.waiting' | translate" [emptyHeading]="'aiGovernance.noWaiting' | translate" />
      @if (all.rejection_words.length) {
        <h2>{{ 'aiGovernance.words' | translate }}</h2>
        <ul class="chip-list" data-words>@for (one of all.rejection_words; track one.word) { <li class="chip" dir="auto">{{ one.word }} <span class="count">{{ format.number(one.count) }}</span></li> }</ul>
      }
    }
  `,
  styles: '.section-header { margin: 0; }',
})
export class AiApprovalFiguresComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly kinds = inject(ApprovalWords);
  protected readonly format = inject(LocalFormat);

  protected readonly periods = PERIODS;
  protected readonly days = signal<(typeof PERIODS)[number]>(30);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ days: this.days(), turn: this.turn() }), ({ days }) => this.sdk.get<ApprovalMetrics>('/api/v1/admin/approvals/metrics', { query: { days } }));
  protected readonly columns = computed<DataColumn<Approver>[]>(() => [
    { key: 'approver_id', label: this.say('person'), value: row => this.names.record(PERSON, row.approver_id) },
    { key: 'decisions', label: this.say('decisions'), kind: 'number' },
    { key: 'approved', label: this.say('approved'), kind: 'number', value: row => (row.decisions ? row.approved / row.decisions : 0), written: row => this.format.percent(row.decisions ? row.approved / row.decisions : 0) },
    { key: 'median_seconds', label: this.say('median'), kind: 'number', written: row => (row.median_seconds === null ? '—' : this.time(row.median_seconds)) },
    { key: 'warning', label: this.say('note') },
  ]);
  protected readonly waiting = computed<DataColumn<Waiting>[]>(() => [
    { key: 'action_type', label: this.say('kind'), value: row => this.kinds.of(row.action_type) },
    { key: 'pending', label: this.say('count'), kind: 'number' },
    { key: 'oldest', label: this.say('oldest'), kind: 'ago' },
  ]);

  /** Seconds are worth telling here: a yes within three of them was not read. */
  private time(seconds: number): string {
    return seconds < 60 ? this.format.number(Math.round(seconds), { style: 'unit', unit: 'second' }) : this.format.duration(seconds * 1000);
  }

  private say(key: string): string { return this.lang.translate(`aiGovernance.${key}`); }
}
