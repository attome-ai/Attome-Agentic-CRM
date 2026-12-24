import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent, PickListComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';
import { map } from 'rxjs';

import { AiBehindComponent, type Behind } from '../behind.component';
import { AiWorkShareService, type DoneBy, type ProcessShare, type ShareDay } from './ai-work-share.service';

const PERIODS = [7, 30, 90, 365] as const;

/** How much of each kind of work agents finish, and how much people do. */
@Component({
  selector: 'xrm-ai-work-share',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiBehindComponent, CellDirective, DashboardChartComponent, DataTableComponent, MessageComponent, PageHeaderComponent, PickListComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiWorkShare.title' | translate" [lead]="'aiWorkShare.lead' | translate" [crumb]="'aiPerformance.title' | translate" crumbLink="/xrm/ai/agents/performance">
        <a class="btn" routerLink="/xrm/entity/ai_work_measure/list">{{ 'aiWorkShare.measures' | translate }}</a>
      </base-page-header>
      <div class="seg" role="group" [attr.aria-label]="'aiPerformance.period' | translate">
        @for (span of periods; track span) { <button type="button" [attr.data-days]="span" [attr.aria-pressed]="length() === span" (click)="last(span)">{{ 'aiPerformance.days' | translate: { days: span } }}</button> }
      </div>
      @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (found.value()?.items; as all) {
        @if (shown(); as now) {
          <div class="with-list">
            <base-pick-list [items]="picks()" [chosen]="now.process_key" [label]="'aiWorkShare.process' | translate" (picked)="chosen.set($event)" />
            <div class="page-stack">
              <h2>{{ name(now) }}</h2>
              <div class="figures">
                <div class="figure"><span class="figure-name">{{ 'aiWorkShare.share' | translate }}</span><span class="figure-value" data-share>{{ now.share === null ? '—' : format.percent(now.share) }}</span>@if (now.share === null) { <span class="figure-note">{{ 'aiWorkShare.nothing' | translate }}</span> }</div>
                <div class="figure"><span class="figure-name">{{ 'aiWorkShare.agents' | translate }}</span><span class="figure-value">{{ format.number(now.done_by_agent) }}</span></div>
                <div class="figure"><span class="figure-name">{{ 'aiWorkShare.people' | translate }}</span><span class="figure-value">{{ format.number(now.done_by_person) }}</span></div>
                <div class="figure"><span class="figure-name">{{ 'aiWorkShare.handed' | translate }}</span><span class="figure-value">{{ format.number(now.handed_between) }}</span></div>
              </div>
              @if (now.days.length) {
                @if (line(); as drawn) { <section class="card"><h3>{{ 'aiWorkShare.trend' | translate }}</h3><attome-dashboard-chart kind="line" [title]="'aiWorkShare.trend' | translate" [categories]="drawn.categories" [series]="drawn.series" /></section> }
                <base-data-table testId="share-days" rowKey="day" sort="-day" [columns]="columns()" [rows]="now.days" [label]="'aiWorkShare.trend' | translate">
                  <ng-template [baseCell]="now.days" column="done_by_agent" let-row>@if (row.done_by_agent) { <button type="button" class="btn-link" data-by="agent" (click)="open(row.day, 'agent')">{{ format.number(row.done_by_agent) }}</button> } @else { 0 }</ng-template>
                  <ng-template [baseCell]="now.days" column="done_by_person" let-row>@if (row.done_by_person) { <button type="button" class="btn-link" data-by="person" (click)="open(row.day, 'person')">{{ format.number(row.done_by_person) }}</button> } @else { 0 }</ng-template>
                </base-data-table>
              }
            </div>
          </div>
        } @else if (!all.length) {
          <base-message kind="empty" icon="las la-stopwatch" [heading]="'aiWorkShare.none' | translate" [text]="'aiWorkShare.noneText' | translate"><a class="btn btn-primary" routerLink="/xrm/entity/ai_work_measure/list">{{ 'aiWorkShare.measures' | translate }}</a></base-message>
        }
      } @else { <base-message kind="loading" /> }
    </section>
    @if (behind(); as what) { <xrm-ai-behind [what]="what" (closed)="behind.set(null)" /> }
  `,
  styles: 'attome-dashboard-chart { display: block; block-size: 15rem; } h2, h3 { margin-block-start: 0; } .page-stack > h2 { margin: 0; }',
})
export class AiWorkShareComponent {
  private readonly service = inject(AiWorkShareService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  readonly days = input<string>();

  protected readonly periods = PERIODS;
  protected readonly length = computed(() => PERIODS.find(one => String(one) === this.days()) ?? 30);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => { const to = this.format.today(); return { from: addDays(to, 1 - this.length()), to, turn: this.turn() }; }, ({ from, to }) => this.service.summary(from, to),
  );
  /** The kind of work on the right; the first one until another is chosen. */
  protected readonly chosen = signal<string | null>(null);
  protected readonly shown = computed(() => { const all = this.found.value()?.items ?? []; return all.find(one => one.process_key === this.chosen()) ?? all.at(0) ?? null; });
  protected readonly picks = computed(() => (this.found.value()?.items ?? []).map(one => ({ id: one.process_key, name: this.name(one), count: one.share === null ? undefined : this.format.percent(one.share) })));
  protected readonly behind = linkedSignal<ProcessShare | null, Behind | null>({ source: this.shown, computation: () => null });
  protected readonly columns = computed<DataColumn<ShareDay>[]>(() => [
    { key: 'day', label: this.say('day'), kind: 'day' },
    { key: 'done_by_agent', label: this.say('agents'), kind: 'number' },
    { key: 'done_by_person', label: this.say('people'), kind: 'number' },
    { key: 'handed_between', label: this.say('handed'), kind: 'number' },
  ]);
  protected readonly line = computed<{ categories: ChartCategory[]; series: ChartSeries[] } | null>(() => {
    const days = this.shown()?.days ?? [];
    if (days.length < 2) return null;
    const points = (key: 'done_by_agent' | 'done_by_person') => days.map(one => ({ trackKey: one.day, label: this.format.day(one.day), value: one[key], key: null }));
    return {
      categories: days.map(({ day }) => ({ trackKey: day, label: this.format.day(day), short: this.format.shortDay(day), date: day, scale: true })),
      series: [
        { trackKey: 'agent', name: this.say('agents'), color: chartColor(0), points: points('done_by_agent') },
        { trackKey: 'person', name: this.say('people'), color: chartColor(1), points: points('done_by_person') },
      ],
    };
  });

  protected name(process: ProcessShare): string { return (this.lang.current() === 'ar' && process.label_ar) || process.label || process.process_key; }

  protected last(days: number): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { days: days === 30 ? null : days }, queryParamsHandling: 'merge' });
  }

  protected open(day: string, by: DoneBy): void {
    const process = this.shown()?.process_key;
    if (!process) return;
    this.behind.set({
      heading: this.say(`behind.${by}`, { day: this.format.day(day) }),
      ask: from => this.service.events(process, day, by, from).pipe(map(({ items, next_cursor }) => ({ items: items.map(one => ({ id: one.id, at: one.at, entity: one.entity, record: one.record_id })), next: next_cursor ?? null }))),
    });
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`aiWorkShare.${key}`, values); }
}
