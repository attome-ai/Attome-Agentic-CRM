import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ATTOME_CONFIG, type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';
import { map } from 'rxjs';

import { checkName, timeWords } from '../words';

/** `attome_ops::freshness::Freshness`. */
export interface DrillFreshness {
  kind: string;
  status: 'fresh' | 'stale' | 'failed' | 'never';
  last_run_at: string | null;
  last_ok_run_at: string | null;
  period_days: number;
  failing_checks: string[];
}

/** `attome_ops::drills::DrillRun`. */
export interface DrillRun {
  id: string;
  kind: string;
  started_at: string;
  finished_at: string;
  overall_ok: boolean;
  restore_ok: boolean;
  provenance_ok: boolean;
  rpo_seconds: number | null;
  rto_seconds: number | null;
  data_size_bytes: number | null;
  platform_version: string;
  key_id: string;
  sha256: string;
  uploaded_by: string | null;
  created_at: string;
  /** AB9-T8: the fault a chaos drill injected. */
  fault?: string | null;
}

/** `attome_ops::drill_schedules::DrillSchedule`. */
export interface DrillSchedule {
  id: string;
  kind: string;
  cadence: 'weekly' | 'monthly' | 'quarterly';
  enabled: boolean;
  next_due_at: string | null;
  last_run_id: string | null;
  row_version: number;
  updated_by: string | null;
  updated_at: string | null;
}

/** One kind of drill: how it stands and when it runs. */
export interface DrillKind extends DrillFreshness { schedule: DrillSchedule | null }

interface Page<T> { items: T[]; total: number }

const PAGE_SIZE = 20;
const TONES = { fresh: 'good', stale: 'warning', failed: 'danger', never: 'neutral' } as const;

/**
 * How long each drill of one kind took and how much would have been lost,
 * oldest first: what a chart needs. Nothing before the second drill that was
 * timed. All points share one unit, the largest that fits.
 */
export function timesOf(runs: readonly DrillRun[]): { unit: string; runs: DrillRun[]; by: number } | null {
  const timed = runs.filter(run => run.rpo_seconds !== null || run.rto_seconds !== null)
    .sort((a, b) => a.finished_at.localeCompare(b.finished_at));
  if (timed.length < 2) return null;
  const longest = Math.max(...timed.flatMap(run => [run.rpo_seconds ?? 0, run.rto_seconds ?? 0]));
  const [unit, by] = longest < 180 ? ['second', 1] as const : longest < 10_800 ? ['minute', 60] as const : ['hour', 3600] as const;
  return { unit, by, runs: timed };
}

/**
 * AB4-T11: whether the platform can be brought back, as the drills last
 * proved it: one row for each kind of drill with its schedule, then every
 * drill's signed result, and the evidence of a period for an auditor. The
 * server never runs a drill; the drill host asks what is due.
 */
@Component({
  selector: 'attome-ops-drill-history',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DashboardChartComponent, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'ops.drills.title' | translate" [lead]="'ops.drills.lead' | translate">
        @if (mayRead()) { <button type="button" class="btn" data-testid="dh-pack" (click)="packing.set(true)">{{ 'ops.drills.auditorPack' | translate }}</button> }
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table rowKey="kind" testId="dh-kinds" [columns]="kindColumns()" [rows]="kinds()" [error]="fresh.error() || schedules.error()"
                       [label]="'ops.drills.title' | translate" [emptyHeading]="'ops.drills.noKinds' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="kinds()" let-kind>
          @if (mayManage() && kind.schedule; as schedule) {
            <button type="button" class="btn btn-sm" [attr.data-switch]="kind.kind" [disabled]="busy()" (click)="turnTo(schedule, !schedule.enabled)">
              {{ (schedule.enabled ? 'ops.drills.turnOff' : 'ops.drills.turnOn') | translate }}</button>
          }
        </ng-template>
      </base-data-table>

      <h2>{{ 'ops.drills.results' | translate }}</h2>
      @if (times(); as drawn) {
        <article class="card">
          <h3>{{ 'ops.drills.times' | translate }}</h3>
          <attome-dashboard-chart kind="line" [title]="'ops.drills.times' | translate" [unit]="drawn.unit" [categories]="drawn.categories" [series]="drawn.series" />
        </article>
      }
      <base-data-table testId="dh-runs" [columns]="runColumns()" [rows]="runs.value()?.items" [error]="runs.error()"
                       [total]="runs.value()?.total ?? 0" [at]="page()" [pageSize]="pageSize" (turned)="page.set($event)"
                       [label]="'ops.drills.results' | translate" [emptyHeading]="'ops.drills.noRuns' | translate" [emptyText]="'ops.drills.noRunsText' | translate" (retry)="reload()">
        <select tableFilter data-testid="dh-kind" [attr.aria-label]="'ops.drills.kindLabel' | translate" (change)="show($any($event.target).value)">
          <option value="">{{ 'ops.drills.allKinds' | translate }}</option>
          @for (one of kinds() ?? []; track one.kind) { <option [value]="one.kind" [selected]="one.kind === kind()">{{ 'ops.drills.kind.' + one.kind | translate }}</option> }
        </select>
      </base-data-table>

      <base-modal testId="dh-pack-dialog" [open]="packing()" [heading]="'ops.drills.auditorPack' | translate" [lead]="'ops.drills.packText' | translate" (closed)="packing.set(false)">
        <div class="form-row-2">
          <label class="field"><span>{{ 'ops.drills.from' | translate }}</span>
            <input type="date" data-testid="dh-from" [max]="to()" [value]="from()" (input)="from.set($any($event.target).value)" /></label>
          <label class="field"><span>{{ 'ops.drills.to' | translate }}</span>
            <input type="date" data-testid="dh-to" [min]="from()" [value]="to()" (input)="to.set($any($event.target).value)" /></label>
        </div>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="packing.set(false)">{{ 'work.keep' | translate }}</button>
          @if (packUrl(); as address) {
            <a class="btn btn-primary" data-testid="dh-pack-download" [href]="address" download (click)="packing.set(false)">{{ 'ops.drills.download' | translate }}</a>
          } @else {
            <button type="button" class="btn btn-primary" disabled>{{ 'ops.drills.download' | translate }}</button>
          }
        </ng-container>
      </base-modal>
    </section>
  `,
  styles: 'attome-dashboard-chart { display: block; block-size: 14rem; }',
})
export class DrillHistoryComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly config = inject(ATTOME_CONFIG);

  protected readonly pageSize = PAGE_SIZE;
  private readonly turn = signal(0);
  protected readonly page = signal(1);
  protected readonly kind = signal('');
  private readonly asked = () => this.turn() + 1;
  protected readonly fresh = answerTo(this.asked, () => this.sdk.get<Page<DrillFreshness>>('/api/v1/ops/drills/freshness').pipe(map(page => page.items)));
  protected readonly schedules = answerTo(this.asked, () => this.sdk.get<Page<DrillSchedule>>('/api/v1/ops/drill-schedules').pipe(map(page => page.items)));
  protected readonly runs = answerTo(() => ({ page: this.page(), kind: this.kind(), turn: this.turn() }), ({ page, kind }) => {
    const query: Record<string, string> = { page: String(page), page_size: String(PAGE_SIZE) };
    if (kind) query['kind'] = kind;
    return this.sdk.get<Page<DrillRun>>('/api/v1/ops/drills', { query }).pipe(map(found => ({ ...found, kind })));
  });

  protected readonly kinds = computed<DrillKind[] | null>(() => {
    const [kinds, schedules] = [this.fresh.value(), this.schedules.value()];
    return kinds && schedules && kinds.map(one => ({ ...one, schedule: schedules.find(schedule => schedule.kind === one.kind) ?? null }));
  });

  protected readonly mayManage = signal(false);
  protected readonly mayRead = signal(false);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly packing = signal(false);
  protected readonly to = signal(this.format.today());
  protected readonly from = signal(`${this.format.today().slice(0, 4)}-01-01`);
  /** The pack of the two days, or null while they are no period. */
  protected readonly packUrl = computed(() => {
    const [from, to] = [this.from(), this.to()];
    return from && to && from <= to ? `${this.config.apiUrl}/api/v1/ops/drills/auditor-pack?${new URLSearchParams({ from, to })}` : null;
  });

  protected readonly kindColumns = computed<DataColumn<DrillKind>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.drills.${key}`);
    return [
      { key: 'kind', label: say('kindLabel'), value: one => say(`kind.${one.kind}`), note: one => say(`proves.${one.kind}`) },
      { key: 'status', label: say('result'), kind: 'status', value: one => say(`status.${one.status}`), tone: one => TONES[one.status] },
      { key: 'last_ok_run_at', label: say('lastPassed'), kind: 'day',
        note: one => one.failing_checks.length ? say('failedAt') + ' ' + this.format.list(one.failing_checks.map(check => checkName(check, this.lang))) : null },
      { key: 'runs', label: say('runs'), value: one => one.schedule && say(one.schedule.enabled ? `cadence.${one.schedule.cadence}` : 'off'),
        note: ({ schedule }) => schedule?.enabled && schedule.next_due_at ? this.lang.translate('ops.drills.next', { day: this.format.day(schedule.next_due_at) }) : null },
    ];
  });

  protected readonly runColumns = computed<DataColumn<DrillRun>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.drills.${key}`);
    return [
      { key: 'finished_at', label: say('when'), kind: 'moment', link: run => ['/xrm/ops/drills', run.id] },
      { key: 'kind', label: say('kindLabel'), value: run => say(`kind.${run.kind}`), note: run => run.fault && this.faultName(run.fault) },
      { key: 'overall_ok', label: say('result'), kind: 'status', value: run => say(run.overall_ok ? 'passed' : 'failed'), tone: run => run.overall_ok ? 'good' : 'danger' },
      { key: 'rpo_seconds', label: say('lost'), kind: 'number', written: run => timeWords(run.rpo_seconds, this.format) },
      { key: 'rto_seconds', label: say('back'), kind: 'number', written: run => timeWords(run.rto_seconds, this.format) },
      { key: 'data_size_bytes', label: say('size'), kind: 'number', written: run => this.format.bytes(run.data_size_bytes), wideOnly: true },
      { key: 'platform_version', label: say('version'), kind: 'code', wideOnly: true },
    ];
  });

  /** The times as a chart, once the list holds one kind of drill only. */
  protected readonly times = computed<{ unit: string; categories: ChartCategory[]; series: ChartSeries[] } | null>(() => {
    const answer = this.runs.value();
    const timed = answer?.kind ? timesOf(answer.items) : null;
    if (!timed) return null;
    const categories = timed.runs.map(run => ({ trackKey: run.id, label: this.format.day(run.finished_at), short: this.format.shortDay(run.finished_at), scale: true }));
    const series = ([['rpo_seconds', 'lost'], ['rto_seconds', 'back']] as const).map(([key, words], index) => ({
      trackKey: key, name: this.lang.translate(`ops.drills.${words}`), color: chartColor(index),
      points: timed.runs.map((run, at) => {
        const seconds = run[key];
        return seconds === null ? null : { trackKey: run.id, label: categories[at].label, value: seconds / timed.by, key: null };
      }),
    }));
    return { unit: timed.unit, categories, series };
  });

  constructor() {
    const access = inject(AccessService);
    access.ready().subscribe(() => {
      this.mayManage.set(access.hasPrivilege('ops.drill.manage'));
      this.mayRead.set(access.hasPrivilege('ops.auditor.read'));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected show(kind: string): void {
    this.kind.set(kind);
    this.page.set(1);
  }

  /** Turns a schedule on or off, with the version that was shown. */
  protected turnTo(schedule: DrillSchedule, enabled: boolean): void {
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    this.sdk.patch<DrillSchedule>(`/api/v1/ops/drill-schedules/${encodeURIComponent(schedule.id)}`, { body: { enabled }, ifMatch: schedule.row_version }).subscribe({
      next: () => {
        this.busy.set(false);
        this.done.set(this.lang.translate(enabled ? 'ops.drills.isOn' : 'ops.drills.isOff', { name: this.lang.translate(`ops.drills.kind.${schedule.kind}`) }));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private faultName(fault: string): string {
    const key = `ops.fault.${fault.replaceAll('-', '_')}`;
    const words = this.lang.translate(key);
    return words === key ? fault : words;
  }
}
