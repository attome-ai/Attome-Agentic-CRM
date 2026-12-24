import { ChangeDetectionStrategy, Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { ApiError, DayPipe, LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { forkJoin } from 'rxjs';
import { ScheduleGridComponent } from './schedule-grid/schedule-grid.component';
import {
  AssignmentView, KpiRow, LiveRow, OfferRow, PickOption, ScheduleDetail, ScheduleSummary, SwapRow, WorkforceApiService,
} from './workforce-api.service';

export type WorkforceTab = 'schedules' | 'swaps' | 'intraday' | 'adherence' | 'kpis';

const TABS: readonly WorkforceTab[] = ['schedules', 'swaps', 'intraday', 'adherence', 'kpis'];

/** The tab an address names (`…?tab=swaps`), or null. Pure. */
export function tabNamed(name: string | null | undefined): WorkforceTab | null {
  return TABS.find(tab => tab === name) ?? null;
}

/** A KPI's value as shown: hours for overtime, a percentage otherwise. Pure. */
export function kpiText(k: KpiRow): string {
  if (k.value === null) return '—';
  return k.key === 'overtime' ? `${k.value} h` : `${k.value}%`;
}

/** The last `days` days up to `today`, as `YYYY-MM-DD`. Pure. */
export function lastDays(today: Date, days: number): { from: string; to: string } {
  const to = today.toISOString().slice(0, 10);
  const from = new Date(today.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

/** The message for a failed write: a 409 is "changed since you loaded it". Pure. */
export function writeErrorKey(error: Pick<ApiError, 'status'> | null | undefined): string | null {
  if (!error) return null;
  return error.status === 409 ? 'xrm.workforce.conflict' : null;
}

/**
 * G17-T13: the workforce screens. Planners pick a planning group, build a
 * draft schedule for a period, look at it as a grid with its coverage, move
 * an assignment (to another person) and publish it; a write that lost a race
 * says so and asks to reload. Swaps waiting for a planner, intraday
 * proposals waiting to be sent and the group's live adherence are the other
 * tabs. Labels are in Arabic and English; dates show Hijri beside Gregorian.
 */
@Component({
  selector: 'xrm-workforce-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AppMissingComponent, DayPipe, MessageComponent, ModalComponent, MomentPipe, PageHeaderComponent, ScheduleGridComponent, StatusComponent, TranslatePipe,
  ],
  templateUrl: './workforce-page.component.html',
})
export class WorkforcePageComponent implements OnInit {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);

  /** `?group=` and `?tab=`: what a measure's link opens. */
  readonly group = input<string>();
  readonly tab = input<string>();

  readonly tabs = TABS;
  readonly shownTab = signal<WorkforceTab>('schedules');

  readonly groups = signal<PickOption[]>([]);
  readonly users = signal<PickOption[]>([]);
  readonly shownGroup = signal<string>('');
  readonly schedules = signal<ScheduleSummary[]>([]);
  readonly detail = signal<ScheduleDetail | null>(null);
  readonly swaps = signal<SwapRow[]>([]);
  readonly proposals = signal<OfferRow[]>([]);
  readonly live = signal<LiveRow[]>([]);
  readonly kpis = signal<KpiRow[]>([]);

  readonly buildFrom = signal('');
  readonly buildTo = signal('');
  readonly editing = signal<AssignmentView | null>(null);
  readonly moveTo = signal('');
  readonly confirmPublish = signal(false);

  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** The app this page belongs to is not installed here. */
  readonly missing = signal(false);
  readonly notice = signal<string | null>(null);

  private readonly names = computed(() => new Map(this.users().map(u => [u.id, u.label])));
  readonly isDraft = computed(() => this.detail()?.status === 'draft');
  readonly inAdherence = computed(() => this.live().filter(r => r.in_adherence).length);

  ngOnInit(): void {
    forkJoin({ groups: this.api.groups(), users: this.api.users() }).subscribe({
      next: r => {
        this.groups.set(r.groups);
        this.users.set(r.users);
        const start = r.groups.find(g => g.id === this.group()) ?? r.groups[0];
        if (start) this.pickGroup(start.id);
        const tab = tabNamed(this.tab());
        if (tab) this.pickTab(tab);
      },
      error: (e: ApiError) => {
        if (e.status === 404) this.missing.set(true);
        else this.fail(e);
      },
    });
  }

  tabKey(tab: WorkforceTab): string {
    switch (tab) {
      case 'swaps': return 'xrm.workforce.tabs.swaps';
      case 'intraday': return 'xrm.workforce.tabs.intraday';
      case 'adherence': return 'xrm.workforce.tabs.adherence';
      case 'kpis': return 'xrm.workforce.tabs.kpis';
      default: return 'xrm.workforce.tabs.schedules';
    }
  }

  userName(id: string | null | undefined): string {
    return (id && this.names().get(id)) ?? id ?? '';
  }

  /** The tab a measure's link names; none when it leads elsewhere. */
  tabOf(drill: string): WorkforceTab | null {
    return tabNamed(new URLSearchParams(drill.split('?')[1]).get('tab'));
  }

  kpiKey(key: string): string {
    return `xrm.workforce.kpi.${key}`;
  }

  kpiText(k: KpiRow): string {
    return kpiText(k);
  }

  pickTab(tab: WorkforceTab): void {
    this.shownTab.set(tab);
    this.error.set(null);
    if (tab === 'swaps') this.api.swaps().subscribe({ next: s => this.swaps.set(s), error: (e: ApiError) => this.fail(e) });
    if (tab === 'intraday') this.api.proposals().subscribe({ next: p => this.proposals.set(p), error: (e: ApiError) => this.fail(e) });
    if (tab === 'adherence' && this.shownGroup()) {
      this.api.live(this.shownGroup()).subscribe({ next: l => this.live.set(l), error: (e: ApiError) => this.fail(e) });
    }
    if (tab === 'kpis' && this.shownGroup()) {
      const { from, to } = lastDays(new Date(), 7);
      this.api.kpis(this.shownGroup(), from, to).subscribe({ next: k => this.kpis.set(k), error: (e: ApiError) => this.fail(e) });
    }
  }

  pickGroup(id: string): void {
    this.shownGroup.set(id);
    this.detail.set(null);
    this.api.schedules(id).subscribe({ next: s => this.schedules.set(s), error: (e: ApiError) => this.fail(e) });
  }

  open(id: string): void {
    this.confirmPublish.set(false);
    this.editing.set(null);
    this.api.schedule(id).subscribe({ next: d => this.detail.set(d), error: (e: ApiError) => this.fail(e) });
  }

  build(): void {
    const group = this.shownGroup();
    if (!group || !this.buildFrom() || !this.buildTo()) {
      this.error.set(this.lang.translate('xrm.workforce.buildNeedsDates'));
      return;
    }
    this.run(this.api.build(group, this.buildFrom(), this.buildTo()), () => {
      this.notice.set(this.lang.translate('xrm.workforce.buildQueued'));
      this.pickGroup(group);
    });
  }

  publish(): void {
    const d = this.detail();
    if (!d) return;
    this.confirmPublish.set(false);
    this.run(this.api.publish(d.id, d.row_version), () => {
      this.notice.set(this.lang.translate('xrm.workforce.published'));
      this.open(d.id);
    });
  }

  edit(assignment: AssignmentView): void {
    this.editing.set(assignment);
    this.moveTo.set(assignment.user_id ?? '');
  }

  saveMove(): void {
    const a = this.editing();
    const d = this.detail();
    if (!a || !d || !this.moveTo()) return;
    this.run(this.api.moveAssignment(a.id, a.row_version, { user_id: this.moveTo() }), () => {
      this.editing.set(null);
      this.open(d.id);
    });
  }

  decide(swap: SwapRow, approve: boolean): void {
    this.run(this.api.decideSwap(swap.id, approve, null), () => this.pickTab('swaps'));
  }

  send(offer: OfferRow): void {
    this.run(this.api.sendOffer(offer.id), () => this.pickTab('intraday'));
  }

  private run(call: ReturnType<WorkforceApiService['sendOffer']>, done: () => void): void {
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        done();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.fail(e);
      },
    });
  }

  private fail(e: ApiError): void {
    const key = writeErrorKey(e);
    this.error.set(key ? this.lang.translate(key) : this.lang.errorText(e) || null);
  }
}
