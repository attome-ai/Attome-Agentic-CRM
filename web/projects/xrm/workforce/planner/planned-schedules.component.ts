import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, model, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, PickListComponent, StatusComponent, pageWork, stateText } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type AssignmentView, type ScheduleSummary, WorkforceApiService } from '../workforce-api.service';
import { MoveShiftComponent } from './move-shift.component';
import { PlanShiftsComponent } from './plan-shifts.component';
import { ScheduleGridComponent } from './schedule-grid.component';

/** How often a draft that is being made is looked for, and how many times. */
const LOOK_EVERY = 4000;
const LOOKS = 45;

/** A draft that is being made: its days, the schedules there were before, and how often it was looked for. */
interface Expected { from: string; to: string; known: readonly string[]; looks: number }

/** The schedules of a planning group: making a draft, changing its shifts, publishing it. */
@Component({
  selector: 'xrm-planned-schedules',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MoveShiftComponent, OutcomeComponent, PickListComponent, PlanShiftsComponent, ScheduleGridComponent, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    @if (expected(); as next) {
      @if (next.looks < looks) { <p class="notice" data-tone="info" role="status" data-testid="making"><i class="las la-circle-notch spin" aria-hidden="true"></i>{{ 'xrm.workforce.plan.making' | translate: { days: format.days(next.from, next.to) } }}</p> }
      @else { <p class="notice" data-tone="warning" role="alert" data-testid="making"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'xrm.workforce.plan.late' | translate: { days: format.days(next.from, next.to) } }}</p> }
    }
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="read()" /> }
    @else if (found.value(); as all) {
      @if (all.length) {
        <div class="with-list">
          <base-pick-list [items]="picks()" [chosen]="open()" [label]="'xrm.workforce.tabs.schedules' | translate" (picked)="show($event)" />
          <section class="card" data-testid="schedule">
            @if (detail.error(); as text) { <base-message kind="error" [text]="text" (retry)="read()" /> }
            @else if (detail.value(); as schedule) {
              <div class="section-header">
                <h2>{{ daysOf(schedule) }} <base-status [state]="schedule.status" /></h2>
                @if (mayChange() && schedule.status === 'draft') { <button type="button" class="btn btn-primary" data-testid="publish" [disabled]="work.busy()" (click)="publish(schedule)">{{ 'xrm.workforce.publish.go' | translate }}</button> }
              </div>
              @if (schedule.status === 'superseded') { <p class="muted">{{ 'xrm.workforce.replaced' | translate }}</p> }
              <xrm-schedule-grid [schedule]="schedule" [editable]="mayChange() && schedule.status !== 'superseded'" (picked)="moving.set($event)" />
            } @else { <base-message kind="loading" /> }
          </section>
        </div>
      } @else if (!expected()) {
        <base-message kind="empty" icon="las la-calendar" [heading]="'xrm.workforce.plan.none' | translate" [text]="'xrm.workforce.plan.noneText' | translate">
          @if (mayPlan()) { <button type="button" class="btn btn-primary" data-testid="plan-first" (click)="planning.set(true)">{{ 'xrm.workforce.plan.open' | translate }}</button> }
        </base-message>
      }
    } @else { <base-message kind="loading" /> }

    @if (planning()) { <xrm-plan-shifts [group]="group()" [schedules]="found.value() ?? []" (closed)="planning.set(false)" (planned)="expect($event)" /> }
    @if (moving(); as shift) {
      <xrm-move-shift [shift]="shift" [group]="group()" [published]="detail.value()?.status === 'published'" (closed)="moving.set(null)" (saved)="moved($event)" />
    }
  `,
  styles: '.section-header h2 { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; } .section-header + .muted { margin: 0 0 .75rem; }',
})
export class PlannedSchedulesComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  readonly group = input.required<string>();
  /** The schedule the address names. */
  readonly schedule = input<string>();
  readonly mayPlan = input(false);
  readonly mayChange = input(false);
  /** The dialog for a new draft is open. */
  readonly planning = model(false);

  protected readonly looks = LOOKS;
  protected readonly work = pageWork(() => this.read());
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ group: this.group(), turn: this.turn() }), ({ group }) => this.api.schedules(group));
  protected readonly expected = linkedSignal<string, Expected | null>({ source: this.group, computation: () => null });

  /** The schedule on the right: the one the address names, or else the first draft, or else the latest. */
  protected readonly open = computed(() => {
    const all = this.found.value() ?? [];
    return (all.find(one => one.id === this.schedule()) ?? all.find(one => one.status === 'draft') ?? all.at(0))?.id ?? null;
  });
  protected readonly detail = answerTo(
    () => { const id = this.open(); return id ? `${id} ${this.turn()}` : null; },
    asked => this.api.schedule(asked.split(' ')[0]),
  );
  protected readonly picks = computed(() => (this.found.value() ?? []).map(one => ({ id: one.id, name: this.daysOf(one), note: stateText(this.lang, one.status) })));
  protected readonly moving = signal<AssignmentView | null>(null);

  constructor() {
    // A draft is made in the background; the page looks for it until it is there.
    effect(onCleanup => {
      const next = this.expected();
      const all = this.found.value();
      if (!next || !all || this.found.loading()) return;
      const made = all.find(one => !next.known.includes(one.id));
      if (made) {
        this.expected.set(null);
        this.work.done.set(this.lang.translate('xrm.workforce.plan.ready'));
        this.show(made.id);
      } else if (next.looks < LOOKS) {
        const timer = setTimeout(() => { this.expected.set({ ...next, looks: next.looks + 1 }); this.read(); }, LOOK_EVERY);
        onCleanup(() => clearTimeout(timer));
      }
    });
  }

  protected daysOf({ period_from, period_to }: ScheduleSummary): string {
    return period_from ? this.format.days(period_from, period_to ?? period_from) : this.lang.translate('names.unnamed');
  }

  protected read(): void { this.turn.update(turn => turn + 1); }

  protected show(id: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { schedule: id }, queryParamsHandling: 'merge' });
  }

  protected expect(days: { from: string; to: string }): void {
    this.work.clear();
    this.expected.set({ ...days, known: (this.found.value() ?? []).map(one => one.id), looks: 0 });
    this.planning.set(false);
  }

  protected moved(said: string): void {
    this.moving.set(null);
    this.work.clear();
    this.work.done.set(said);
    this.read();
  }

  protected async publish(schedule: ScheduleSummary): Promise<void> {
    const days = this.daysOf(schedule);
    const replaced = (this.found.value() ?? []).filter(one => one.status === 'published' && (one.period_from ?? '') <= (schedule.period_to ?? '') && (one.period_to ?? '') >= (schedule.period_from ?? ''));
    const agreed = await this.dialogs.confirm({
      title: this.lang.translate('xrm.workforce.publish.title', { days }),
      message: [this.lang.translate('xrm.workforce.publish.text'), ...replaced.map(one => this.lang.translate('xrm.workforce.publish.replaces', { days: this.daysOf(one) }))].join(' '),
      confirmText: this.lang.translate('xrm.workforce.publish.go'),
    });
    if (agreed) await this.work.run(this.api.publish(schedule), this.lang.translate('xrm.workforce.publish.done', { days }), this.lang.translate('xrm.workforce.publish.notDraft'));
  }
}
