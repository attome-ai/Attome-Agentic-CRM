import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { publishedAgents } from '../../words';
import { AiAgentFiguresComponent } from './agent-figures.component';
import { type AgentPerformance, AiAgentPerformanceService, cost } from './ai-agent-performance.service';

const PERIODS = [7, 30, 90, 365] as const;

/** What each agent got done; one of them, day by day, at `?id=`. The figures are made at night, so the newest day is yesterday. */
@Component({
  selector: 'xrm-ai-agent-performance',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiAgentFiguresComponent, DataTableComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="one() ? name(one()!) : ('aiPerformance.title' | translate)" [lead]="one() ? null : ('aiPerformance.lead' | translate)" [crumb]="id() ? ('aiPerformance.title' | translate) : null" crumbLink="/xrm/ai/agents/performance">
        @if (id()) { <a class="btn" routerLink="/xrm/entity/ai_agent/form" [queryParams]="{ id: id() }">{{ 'aiPerformance.open' | translate }}</a> }
        @else { <a class="btn" routerLink="/xrm/ai/agents/work-share">{{ 'aiPerformance.share' | translate }}</a> }
      </base-page-header>
      <div class="seg" role="group" [attr.aria-label]="'aiPerformance.period' | translate">
        @for (span of periods; track span) { <button type="button" [attr.data-days]="span" [attr.aria-pressed]="length() === span" (click)="last(span)">{{ 'aiPerformance.days' | translate: { days: span } }}</button> }
      </div>
      @if (id(); as agent) { <xrm-ai-agent-figures [agent]="agent" [name]="one() ? name(one()!) : ''" [figures]="one()" [from]="range().from" [to]="range().to" /> }
      @else {
        <base-data-table testId="agent-performance" rowKey="agent_id" sort="-tasks_done" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'aiPerformance.title' | translate" [emptyHeading]="'aiPerformance.none' | translate" />
        @if (found.value()?.items?.length) { <p class="hint">{{ 'aiPerformance.estimate' | translate }}</p> }
      }
    </section>
  `,
})
export class AiAgentPerformanceComponent {
  private readonly service = inject(AiAgentPerformanceService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly agents = publishedAgents();

  readonly id = input<string>();
  readonly days = input<string>();

  protected readonly periods = PERIODS;
  protected readonly length = computed(() => PERIODS.find(one => String(one) === this.days()) ?? 30);
  protected readonly range = computed(() => { const to = addDays(this.format.today(), -1); return { from: addDays(to, 1 - this.length()), to }; });
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ ...this.range(), turn: this.turn() }), ({ from, to }) => this.service.summary(from, to));
  protected readonly one = computed(() => this.found.value()?.items.find(row => row.agent_id === this.id()) ?? null);
  protected readonly columns = computed<DataColumn<AgentPerformance>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiPerformance.${key}`);
    const share = (key: 'resolution_rate' | 'accuracy' | 'handoff_rate', label: string): DataColumn<AgentPerformance> => ({ key, label: say(label), kind: 'number', written: row => { const part = row[key]; return part === null ? '—' : this.format.percent(part); } });
    return [
      { key: 'name', label: say('agent'), value: row => this.name(row), link: row => `/xrm/ai/agents/performance?id=${row.agent_id}${this.length() === 30 ? '' : `&days=${this.length()}`}` },
      { key: 'tasks_done', label: say('tasks'), kind: 'number' },
      share('resolution_rate', 'solved'),
      share('accuracy', 'right'),
      share('handoff_rate', 'handoffs'),
      { key: 'time_saved_seconds', label: say('timeSaved'), kind: 'number', wideOnly: true, written: row => (row.time_saved_seconds ? this.format.duration(row.time_saved_seconds * 1000) : '—') },
      { key: 'tokens', label: say('tokens'), kind: 'number', wideOnly: true, value: row => row.input_tokens + row.output_tokens },
      { key: 'cost_per_task_micros', label: say('costPerTask'), kind: 'number', value: row => row.cost_per_task_micros ?? -1, written: row => (row.cost_unit === null ? say('noPrice') : cost(row.cost_per_task_micros, this.format)) },
    ];
  });

  protected name(agent: AgentPerformance): string { return agent.name || this.agents.name(agent.agent_id); }

  protected last(days: number): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { days: days === 30 ? null : days }, queryParamsHandling: 'merge' });
  }
}
