import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe, addDays, weekStart } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';

import { GanttView, ProjectService } from '../../services/project.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** One drawn bar. */
export interface GanttBar {
  id: string;
  name: string;
  row: number;
  /** Days from the chart's first day. */
  start: number;
  length: number;
  critical: boolean;
  milestone: boolean;
  baselineStart: number | null;
  baselineLength: number | null;
}

/** One drawn dependency, from the end (or start) of one bar to another. */
export interface GanttLink {
  fromRow: number;
  fromDay: number;
  toRow: number;
  toDay: number;
  critical: boolean;
}

export interface GanttLayout {
  /** The chart's first day (UTC midnight), as epoch milliseconds. */
  origin: number;
  days: number;
  bars: GanttBar[];
  links: GanttLink[];
}

function day(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  if (Number.isNaN(t)) return null;
  return Math.floor(t / DAY_MS) * DAY_MS;
}

/**
 * V1-T1: lays a project's dated work items out as bars, one row each in
 * plan order, with the baseline under each bar and a link per dependency.
 * Items without dates are left out. Pure, so a spec checks it without a
 * browser.
 */
export function layoutGantt(view: GanttView): GanttLayout {
  const dated = view.items
    .map(item => ({ item, start: day(item.start_date), due: day(item.due_date) }))
    .filter(d => d.start !== null || d.due !== null)
    .map(d => ({ item: d.item, start: (d.start ?? d.due) as number, due: Math.max(d.due ?? d.start as number, d.start ?? 0) }));
  const baseline = new Map((view.baseline?.items ?? []).map(b => [b.work_item_id, b]));
  const all: number[] = [];
  for (const d of dated) { all.push(d.start, d.due); }
  for (const b of baseline.values()) {
    const s = day(b.planned_start); const e = day(b.planned_due);
    if (s !== null) all.push(s);
    if (e !== null) all.push(e);
  }
  if (all.length === 0) return { origin: 0, days: 0, bars: [], links: [] };
  const origin = Math.min(...all);
  const end = Math.max(...all);
  const rowOf = new Map<string, number>();
  const bars: GanttBar[] = dated.map((d, row) => {
    rowOf.set(d.item.id, row);
    const b = baseline.get(d.item.id);
    const bs = day(b?.planned_start); const be = day(b?.planned_due);
    return {
      id: d.item.id,
      name: d.item.name,
      row,
      start: (d.start - origin) / DAY_MS,
      length: Math.max((d.due - d.start) / DAY_MS, 0),
      critical: d.item.is_critical_path === true,
      milestone: d.due === d.start,
      baselineStart: bs !== null ? (bs - origin) / DAY_MS : null,
      baselineLength: bs !== null && be !== null ? Math.max((be - bs) / DAY_MS, 0) : null,
    };
  });
  const barOf = new Map(bars.map(b => [b.id, b]));
  const links: GanttLink[] = [];
  for (const dep of view.dependencies) {
    const from = barOf.get(dep.predecessor_id);
    const to = barOf.get(dep.successor_id);
    if (!from || !to) continue;
    const fromEnd = dep.dependency_type === 'finish_to_start' || dep.dependency_type === 'finish_to_finish';
    const toEnd = dep.dependency_type === 'finish_to_finish' || dep.dependency_type === 'start_to_finish';
    links.push({
      fromRow: from.row,
      fromDay: fromEnd ? from.start + from.length : from.start,
      toRow: to.row,
      toDay: toEnd ? to.start + to.length : to.start,
      critical: from.critical && to.critical,
    });
  }
  return { origin, days: (end - origin) / DAY_MS + 1, bars, links };
}

/** One line across the chart and what stands above it. */
export interface GanttMark {
  /** How far along the chart, in percent. */
  at: number;
  /** The day it stands for (`YYYY-MM-DD`). */
  day: string;
}

/** Up to this many days the chart is marked by weeks, a longer one by months. */
const WEEKS_UNTIL = 98;

/** The weeks (from Sunday) or months that begin within the chart. */
export function ganttMarks(origin: number, days: number): GanttMark[] {
  if (!days) return [];
  const first = new Date(origin).toISOString().slice(0, 10);
  const last = addDays(first, days - 1);
  const marks: GanttMark[] = [];
  const place = (day: string) => ((Date.parse(day) - origin) / DAY_MS / days) * 100;
  let day = days <= WEEKS_UNTIL ? weekStart(first) : `${first.slice(0, 7)}-01`;
  while (day <= last) {
    if (day >= first) marks.push({ at: place(day), day });
    day = days <= WEEKS_UNTIL ? addDays(day, 7) : `${addDays(day, 32).slice(0, 7)}-01`;
  }
  return marks;
}

/**
 * V1-T1: a project's dated work items over time: a bar each, the critical path
 * in red, the kept plan as a thin line under its bar, and what waits for what
 * as lines between them. It reads from the start of the line in both languages.
 */
@Component({
  selector: 'attome-project-gantt',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, RouterLink, TranslatePipe],
  styleUrl: './project-gantt.component.css',
  template: `
    @if (error()) {
      <base-message kind="error" [text]="error()" (retry)="load()" />
    } @else if (!view()) {
      <base-message kind="loading" [rows]="4" />
    } @else if (!layout().bars.length) {
      <base-message kind="empty" icon="las la-calendar" [heading]="'projectGantt.empty' | translate" [text]="'projectGantt.emptyText' | translate" data-gantt-empty />
    } @else {
      <div class="plan" data-gantt [style.--rows]="layout().bars.length" [style.--chart]="chartWidth()" role="group" [attr.aria-label]="'projectGantt.title' | translate">
        <div class="plan-row plan-axis">
          <span class="plan-name"></span>
          <div class="plan-track">
            @for (mark of marks(); track mark.day) { <span class="mark-name" [style.inset-inline-start.%]="mark.at">{{ markName(mark) }}</span> }
          </div>
        </div>
        <div class="rows">
          @for (bar of layout().bars; track bar.id) {
            <div class="plan-row">
              <span class="plan-name"><a class="cell-link" routerLink="/xrm/entity/project_work_item/form" [queryParams]="{ id: bar.id }" [title]="bar.name">{{ bar.name }}</a></span>
              <div class="plan-track">
                @if (bar.baselineStart !== null) {
                  <span class="kept" [style.inset-inline-start.%]="share(bar.baselineStart)" [style.inline-size.%]="share(bar.baselineLength ?? 0)"></span>
                }
                <a class="bar" routerLink="/xrm/entity/project_work_item/form" [queryParams]="{ id: bar.id }" [attr.data-gantt-bar]="bar.id"
                   [attr.data-critical]="bar.critical || null" [attr.data-milestone]="bar.milestone || null" [title]="told(bar)" [attr.aria-label]="told(bar)"
                   [style.inset-inline-start.%]="share(bar.start)" [style.inline-size.%]="share(bar.length)"></a>
              </div>
            </div>
          }
          <div class="over" aria-hidden="true">
            @for (mark of marks(); track mark.day) { <span class="mark" [style.inset-inline-start.%]="mark.at"></span> }
            @if (now(); as at) { <span class="plan-now" [style.inset-inline-start.%]="at"></span> }
            <svg class="flip-rtl" preserveAspectRatio="none" [attr.viewBox]="'0 0 ' + layout().days + ' ' + layout().bars.length">
              @for (link of layout().links; track $index) {
                <path [attr.data-critical]="link.critical || null" [attr.d]="linkPath(link)" />
              }
            </svg>
          </div>
        </div>
      </div>
      <p class="legend">
        <span><i data-kind="planned"></i>{{ 'projectGantt.planned' | translate }}</span>
        <span><i data-kind="critical"></i>{{ 'projectGantt.critical' | translate }}</span>
        @if (view()?.baseline; as plan) { <span><i data-kind="kept"></i>{{ 'projectGantt.kept' | translate: { name: plan.label || format.day(plan.captured_at) } }}</span> }
      </p>
    }
  `,
})
export class ProjectGanttComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ProjectService);
  protected readonly format = inject(LocalFormat);

  readonly projectId = input.required<string>();

  readonly error = signal('');
  readonly view = signal<GanttView | null>(null);

  readonly layout = computed(() => {
    const v = this.view();
    return v ? layoutGantt(v) : { origin: 0, days: 0, bars: [], links: [] };
  });
  protected readonly marks = computed(() => ganttMarks(this.layout().origin, this.layout().days));
  /** Wide enough to tell the days of a short project apart, and no wider than a year needs. */
  protected readonly chartWidth = computed(() => `${Math.min(Math.max(this.layout().days * 0.9, 40), 160)}rem`);
  /** Where today is, while the project runs. */
  protected readonly now = computed(() => {
    const { origin, days } = this.layout();
    const at = (Date.parse(this.format.today()) - origin) / DAY_MS;
    return at > 0 && at < days ? (at / days) * 100 : null;
  });

  constructor() {
    effect(() => {
      this.projectId();
      untracked(() => this.load());
    });
  }

  load(): void {
    this.error.set('');
    this.svc.getGantt(this.projectId()).subscribe({
      next: v => this.view.set(v),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  protected share(days: number): number { return (days / this.layout().days) * 100; }

  protected markName(mark: GanttMark): string {
    return this.layout().days <= WEEKS_UNTIL ? this.format.shortDay(mark.day) : this.format.month(mark.day);
  }

  /** "Design, 1 – 4 Mar 2027". */
  protected told(bar: GanttBar): string {
    const first = new Date(this.layout().origin + bar.start * DAY_MS).toISOString().slice(0, 10);
    const when = bar.length ? this.format.days(first, addDays(first, bar.length)) : this.format.day(first);
    return this.format.list([bar.name, when, ...(bar.critical ? [this.lang.translate('projectGantt.critical')] : [])]);
  }

  /** From the end of what comes first, down (or up) to what waits for it; in days across and rows down. */
  protected linkPath(link: GanttLink): string {
    return `M ${link.fromDay} ${link.fromRow + 0.5} V ${link.toRow + 0.5} H ${link.toDay}`;
  }
}
