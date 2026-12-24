import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';
import { map } from 'rxjs';

import { AiBehindComponent, type Behind } from '../behind.component';
import { type AgentPerformance, type AgentPerformanceDay, AiAgentPerformanceService, type RunsMetric, cost } from './ai-agent-performance.service';

interface Drawn { categories: ChartCategory[]; series: ChartSeries[] }

/** Why the server stopped an agent by itself (`behaviour::kind_name`). */
const TRIPS = ['volume', 'deletes', 'new_entity', 'outside_hours'];

/** One agent day by day, with what it changed in the last hours. */
@Component({
  selector: 'xrm-ai-agent-figures',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiBehindComponent, CellDirective, DashboardChartComponent, DataTableComponent, OutcomeComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    @if (behaviour.value(); as now) {
      @if (now.status === 'suspended') {
        <p class="notice" data-tone="warning" data-stopped><i class="las la-exclamation-triangle" aria-hidden="true"></i>
          @if (now.last_trip; as trip) { {{ 'aiPerformance.behaviour.stopped' | translate: { when: format.moment(trip.at), why: why(trip.reason) } }} } @else { {{ 'aiPerformance.behaviour.stoppedByPerson' | translate }} }
          <button type="button" class="btn-link" data-switch-on [disabled]="work.busy()" (click)="switchOn(now.row_version)">{{ 'aiPerformance.behaviour.switchOn' | translate }}</button></p>
      }
    }
    @if (figures(); as all) {
      <div class="figures">
        <div class="figure"><span class="figure-name">{{ 'aiPerformance.tasks' | translate }}</span><span class="figure-value">{{ format.number(all.tasks_done) }}</span></div>
        @for (one of rates(); track one.key) { <div class="figure"><span class="figure-name">{{ 'aiPerformance.' + one.key | translate }}</span><span class="figure-value">{{ one.value === null ? '—' : format.percent(one.value) }}</span></div> }
        <div class="figure"><span class="figure-name">{{ 'aiPerformance.timeSaved' | translate }}</span><span class="figure-value">{{ all.time_saved_seconds ? format.duration(all.time_saved_seconds * 1000) : '—' }}</span></div>
        <div class="figure"><span class="figure-name">{{ 'aiPerformance.cost' | translate }}</span><span class="figure-value">{{ all.cost_unit === null ? '—' : amount(all.cost_micros) }}</span>@if (all.cost_unit === null) { <span class="figure-note">{{ 'aiPerformance.noPrice' | translate }}</span> }</div>
      </div>
    }
    @if (line(); as drawn) { <section class="card"><h2>{{ 'aiPerformance.trend' | translate }}</h2><attome-dashboard-chart kind="line" [title]="'aiPerformance.trend' | translate" [categories]="drawn.categories" [series]="drawn.series" /></section> }
    @if (hours(); as drawn) {
      <section class="card">
        <h2>{{ 'aiPerformance.behaviour.title' | translate }}</h2>
        <p class="muted">{{ usual() }}</p>
        <attome-dashboard-chart kind="bar" [title]="'aiPerformance.behaviour.title' | translate" [categories]="drawn.categories" [series]="drawn.series" />
      </section>
    }
    <h2>{{ 'aiPerformance.byDay' | translate }}</h2>
    <base-data-table testId="agent-days" rowKey="day" sort="-day" [columns]="columns()" [rows]="days.value()?.items" [error]="days.error()" (retry)="turn.set(turn() + 1)" [label]="'aiPerformance.byDay' | translate" [emptyHeading]="'aiPerformance.none' | translate">
      <ng-template [baseCell]="days.value()?.items" column="tasks_done" let-row>@if (row.tasks_done) { <button type="button" class="btn-link" data-tasks (click)="open(row.day, 'tasks')">{{ format.number(row.tasks_done) }}</button> } @else { 0 }</ng-template>
      <ng-template [baseCell]="days.value()?.items" column="handoffs" let-row>@if (row.handoffs) { <button type="button" class="btn-link" data-handoffs (click)="open(row.day, 'handoffs')">{{ format.number(row.handoffs) }}</button> } @else { 0 }</ng-template>
      <ng-template [baseCell]="days.value()?.items" column="cost_micros" let-row><button type="button" class="btn-link" data-cost (click)="open(row.day, 'cost')">{{ priced(row) }}</button></ng-template>
    </base-data-table>
    <p class="hint">{{ 'aiPerformance.estimate' | translate }}</p>
    @if (behind(); as what) { <xrm-ai-behind [what]="what" (closed)="behind.set(null)" /> }
  `,
  styles: 'attome-dashboard-chart { display: block; block-size: 15rem; } .card > h2 { margin-block-start: 0; }',
})
export class AiAgentFiguresComponent {
  private readonly service = inject(AiAgentPerformanceService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  protected readonly format = inject(LocalFormat);

  readonly agent = input.required<string>();
  readonly name = input('');
  /** The whole time together; `null` while it is on its way, or when it did nothing. */
  readonly figures = input<AgentPerformance | null>(null);
  readonly from = input.required<string>();
  readonly to = input.required<string>();

  protected readonly turn = signal(0);
  protected readonly days = answerTo(() => ({ agent: this.agent(), from: this.from(), to: this.to(), turn: this.turn() }), ({ agent, from, to }) => this.service.daily(agent, from, to));
  /** A help beside the figures: without it the page still works. */
  protected readonly behaviour = answerTo(() => ({ agent: this.agent(), turn: this.turn() }), ({ agent }) => this.service.behaviour(agent));
  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));
  protected readonly behind = signal<Behind | null>(null);

  protected readonly rates = computed(() => { const all = this.figures(); return all ? [{ key: 'solved', value: all.resolution_rate }, { key: 'right', value: all.accuracy }, { key: 'handoffs', value: all.handoff_rate }] : []; });
  protected readonly columns = computed<DataColumn<AgentPerformanceDay>[]>(() => [
    { key: 'day', label: this.say('day'), kind: 'day' },
    { key: 'tasks_done', label: this.say('tasks'), kind: 'number' },
    { key: 'tasks_resolved', label: this.say('resolved'), kind: 'number' },
    { key: 'handoffs', label: this.say('handoffs'), kind: 'number' },
    { key: 'cost_micros', label: this.say('cost'), kind: 'number' },
  ]);

  /** Tasks done and solved, day by day; one day alone is no line. */
  protected readonly line = computed<Drawn | null>(() => {
    const days = this.days.value()?.items ?? [];
    if (days.length < 2) return null;
    const points = (key: 'tasks_done' | 'tasks_resolved') => days.map(one => ({ trackKey: one.day, label: this.format.day(one.day), value: one[key], key: null }));
    return {
      categories: days.map(({ day }) => ({ trackKey: day, label: this.format.day(day), short: this.format.shortDay(day), date: day, scale: true })),
      series: [
        { trackKey: 'done', name: this.say('tasks'), color: chartColor(0), points: points('tasks_done') },
        { trackKey: 'resolved', name: this.say('resolved'), color: chartColor(1), points: points('tasks_resolved') },
      ],
    };
  });
  protected readonly hours = computed<Drawn | null>(() => {
    const hours = this.behaviour.value()?.hours ?? [];
    if (!hours.some(one => one.writes)) return null;
    const name = (hour: string) => this.format.time(hour);
    return {
      categories: hours.map(({ hour }) => ({ trackKey: hour, label: name(hour), scale: true })),
      series: [{ trackKey: 'writes', name: this.say('behaviour.changes'), color: chartColor(0), points: hours.map(({ hour, writes }) => ({ trackKey: hour, label: name(hour), value: writes, key: null })) }],
    };
  });
  protected readonly usual = computed(() => {
    const base = this.behaviour.value()?.baseline;
    if (!base) return this.say('behaviour.learning');
    const round = (value: number | null) => this.format.number(value ?? 0, { maximumFractionDigits: 1 });
    return this.say('behaviour.usual', { mean: round(base.mean_writes_per_hour), spread: round(base.stddev_writes_per_hour) });
  });

  protected amount(micros: number): string { return cost(micros, this.format); }
  protected priced(day: AgentPerformanceDay): string { return day.cost_unit === null ? this.say('noPrice') : this.amount(day.cost_micros); }

  /** The server's own reason reads "automatic: volume"; its numbers are for the log. */
  protected why(reason: string | null): string {
    const kind = TRIPS.find(one => reason?.startsWith(`automatic: ${one}`)) ?? 'other';
    return this.say(`behaviour.why.${kind}`);
  }

  protected open(day: string, metric: RunsMetric): void {
    const agent = this.agent();
    this.behind.set({
      heading: this.say(`behind.${metric}`, { day: this.format.day(day) }),
      ask: from => this.service.runs(agent, day, metric, from).pipe(map(({ items, next_cursor }) => ({
        items: items.map(run => ({ id: run.id, at: run.at, entity: run.regarding_entity, record: run.regarding_id, tokens: run.input_tokens === null ? null : run.input_tokens + (run.output_tokens ?? 0) })), next: next_cursor,
      }))),
    });
  }

  protected async switchOn(version: number | null): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.say('behaviour.askTitle', { name: this.name() }), message: this.say('behaviour.ask'), confirmText: this.say('behaviour.switchOn') });
    if (sure) await this.work.run(this.service.switchOn(this.agent(), version), this.say('behaviour.on'));
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`aiPerformance.${key}`, values); }
}
