import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { actionWords } from '@attome/xrm/core/shipped-names';

import { publishedAgents } from '../words';

/** What one limit has let through so far (`spend_report::SpendLine`). */
export interface SpendLine {
  scope: string;
  /** The kind of work or the agent; empty for all of AI. */
  key: string;
  spent: number;
  cap: number;
  percent: number;
  /** What it comes to if it goes on like this. */
  forecast: number;
}

/** `GET /api/v1/admin/ai/spend` (`spend_report::SpendReport`). */
export interface SpendReport {
  model: string;
  priced: boolean;
  /** From this share of a limit on, answers are kept short. */
  degrade_at_percent: number;
  window_days: number;
  lines: SpendLine[];
}

/** How a limit stands: well within, on the way over it, close to it, or reached. */
export function spendState(line: SpendLine, degradeAt: number): 'ok' | 'ahead' | 'near' | 'over' {
  if (line.percent >= 100) return 'over';
  if (line.percent >= degradeAt) return 'near';
  return line.cap > 0 && line.forecast > line.cap ? 'ahead' : 'ok';
}

const TONES: Record<ReturnType<typeof spendState>, Tone> = { ok: 'good', ahead: 'info', near: 'warning', over: 'danger' };

/** What AI has cost lately, against the limits this server's settings give it. */
@Component({
  selector: 'xrm-ai-spend',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiSpend.title' | translate" [lead]="'aiSpend.lead' | translate: { days: found.value()?.window_days ?? 30 }" />
      @if (unpriced(); as model) {
        <p class="notice" data-tone="warning" data-unpriced><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'aiSpend.unpriced' | translate: { model } }}&ngsp;<a routerLink="/xrm/entity/ai_model/list">{{ 'aiSpend.models' | translate }}</a></p>
      }
      <base-data-table testId="spend" rowKey="key" [columns]="columns()" [rows]="lines()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'aiSpend.title' | translate"
                       [emptyHeading]="'aiSpend.none' | translate" [emptyText]="'aiSpend.noneText' | translate">
        <ng-template [baseCell]="lines()" column="percent" let-row>
          <span class="used"><progress max="100" [value]="row.percent" [attr.aria-label]="'aiSpend.used' | translate"></progress>{{ share(row) }}</span>
        </ng-template>
      </base-data-table>
      @if (lines()?.length && !unpriced()) { <p class="muted">{{ 'aiSpend.priced' | translate: { model: found.value()?.model ?? '' } }}</p> }
    </section>
  `,
  styles: `
    p { margin: 0; }
    .used { display: inline-flex; align-items: center; gap: .5rem; min-inline-size: 9rem; }
    .used progress { flex: 1; min-inline-size: 5rem; }
  `,
})
export class AiSpendComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly agents = publishedAgents();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.sdk.get<SpendReport>('/api/v1/admin/ai/spend'));
  protected readonly lines = computed(() => this.found.value()?.lines ?? null);
  /** The model without a price, so that nothing can be counted. */
  protected readonly unpriced = computed(() => { const report = this.found.value(); return report && !report.priced && report.model ? report.model : null; });
  protected readonly share = (line: SpendLine) => this.format.percent(line.percent / 100);

  protected readonly columns = computed<DataColumn<SpendLine>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiSpend.${key}`);
    const amount = (value: number) => this.format.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const state = (line: SpendLine) => spendState(line, this.found.value()?.degrade_at_percent ?? 100);
    return [
      { key: 'what', label: say('what'), value: row => this.what(row), note: row => (row.scope === 'spend_deployment' ? '' : say(row.scope === 'spend_agent' ? 'agent' : 'feature')) },
      { key: 'spent', label: say('spent'), kind: 'number', written: row => amount(row.spent) },
      { key: 'cap', label: say('cap'), kind: 'number', written: row => amount(row.cap) },
      { key: 'percent', label: say('used') },
      { key: 'forecast', label: say('forecast'), kind: 'number', written: row => amount(row.forecast) },
      { key: 'state', label: say('state'), kind: 'status', value: row => say(`states.${state(row)}`), tone: row => TONES[state(row)] },
    ];
  });

  private what({ scope, key }: SpendLine): string {
    if (scope === 'spend_deployment') return this.lang.translate('aiSpend.all');
    return scope === 'spend_agent' ? this.agents.name(key) : actionWords(key);
  }
}
