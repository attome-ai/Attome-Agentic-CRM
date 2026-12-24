import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService, LangService, LiveChannel, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, PageHeaderComponent, StatusComponent, pageWork } from '@attome/base/ui';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { debounceTime, merge } from 'rxjs';
import { type AssignmentView, type Offer, WorkforceApiService } from '../workforce-api.service';
import { WorkforceWords } from '../workforce-words';
import { GiveShiftComponent } from './give-shift.component';

/** How many days are shown, from today on. */
const DAYS = 14;

/** A person's own shifts of the next days, day by day, and the extra hours and free time they are offered. */
@Component({
  selector: 'xrm-workforce-my-schedule',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, AppMissingComponent, GiveShiftComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack" data-testid="my-schedule">
      <base-page-header [heading]="'xrm.workforce.me.title' | translate" [lead]="'xrm.workforce.me.lead' | translate: { days: days }">
        <xrm-add-record entity="leave_request" testId="ask-leave">{{ 'xrm.workforce.me.askLeave' | translate }}</xrm-add-record>
      </base-page-header>
      <base-outcome [work]="work" />
      @if (shifts.problem()?.kind === 'not_found') { <xrm-app-missing /> }
      @else if (shifts.error(); as text) { <base-message kind="error" [text]="text" (retry)="read()" /> }
      @else if (byDay(); as all) {
        @if (offered().length) {
          <section class="card" data-testid="offers">
            <h2>{{ 'xrm.workforce.me.offers' | translate }}</h2>
            <ul class="row-list">
              @for (one of offered(); track one.id) {
                <li [attr.data-offer]="one.id">
                  <div class="row-text"><span>{{ words.when(one.start, one.end) }}</span><span class="row-note">{{ words.offer(one.kind) }}</span></div>
                  <button type="button" class="btn btn-sm" [attr.data-accept]="one.id" [disabled]="work.busy()" (click)="accept(one)">{{ (one.kind === 'vto' ? 'xrm.workforce.me.takeOff' : 'xrm.workforce.me.takeHours') | translate }}</button>
                </li>
              }
            </ul>
          </section>
        }
        @if (all.length) {
          <section class="card">
            <h2>{{ 'xrm.workforce.me.shifts' | translate }}</h2>
            <ul class="row-list">
              @for (one of all; track one.shift.id) {
                <li [attr.data-shift]="one.shift.id">
                  <div class="row-text"><span>{{ one.when }}</span><span class="row-note">{{ one.note }}</span></div>
                  @if (one.today) { <base-status tone="info" [label]="'ui.today' | translate" /> }
                  @if (waiting().has(one.shift.id)) { <base-status tone="warning" [label]="'xrm.workforce.me.waits' | translate" /> }
                  @else if (one.shift.activity === 'work') { <button type="button" class="btn btn-sm" [attr.data-give]="one.shift.id" (click)="giving.set(one.shift)">{{ 'xrm.workforce.give.open' | translate }}</button> }
                </li>
              }
            </ul>
          </section>
        } @else {
          <base-message kind="empty" icon="las la-calendar" data-testid="no-shifts" [heading]="'xrm.workforce.me.none' | translate" [text]="'xrm.workforce.me.noneText' | translate" />
        }
      } @else { <base-message kind="loading" /> }
    </section>
    @if (giving(); as shift) { <xrm-give-shift [shift]="shift" [people]="team.value()?.people ?? null" (closed)="giving.set(null)" (given)="given($event)" /> }
  `,
  styles: '.page-stack { max-inline-size: 45rem; }',
})
export class MyScheduleComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly format = inject(LocalFormat);
  private readonly me = inject(AuthService).userId;
  protected readonly words = inject(WorkforceWords);

  protected readonly days = DAYS;
  protected readonly work = pageWork(() => this.read());
  protected readonly giving = signal<AssignmentView | null>(null);

  private readonly turn = signal(0);
  protected readonly shifts = answerTo(() => this.turn() + 1, () => { const today = this.format.today(); return this.api.mySchedule(today, addDays(today, DAYS - 1)); });
  protected readonly team = answerTo(() => this.me(), person => this.api.team(person));
  private readonly offers = answerTo(() => this.turn() + 1, () => this.api.openOffers());
  private readonly asked = answerTo(() => this.turn() + 1, () => this.api.asked());

  protected readonly waiting = computed(() => new Set(this.asked.value() ?? []));
  /** Every shift in time order; null until they are read. */
  protected readonly byDay = computed(() => this.shifts.value()
    ?.filter(shift => shift.start_at && shift.end_at)
    .sort((a, b) => (a.start_at ?? '').localeCompare(b.start_at ?? ''))
    .map(shift => {
      const length = this.format.duration(Date.parse(shift.end_at ?? '') - Date.parse(shift.start_at ?? ''));
      return {
        shift, when: this.words.when(shift.start_at, shift.end_at), today: this.format.dayOf(shift.start_at ?? '') === this.format.today(),
        note: shift.activity === 'work' ? length : `${this.words.activity(shift.activity)}, ${length}`,
      };
    }) ?? null);
  /** What this person can take: extra hours while they are free, time off from a shift of their own, both from their own planning groups. */
  protected readonly offered = computed(() => {
    const team = this.team.value();
    if (!team && !this.team.error()) return [];
    const now = Date.now();
    return (this.offers.value() ?? []).filter(({ group, kind, start, end }) => {
      const [from, to] = [Date.parse(start ?? ''), Date.parse(end ?? '')];
      const works = (this.shifts.value() ?? []).some(shift => shift.activity === 'work' && Date.parse(shift.start_at ?? '') < to && Date.parse(shift.end_at ?? '') > from);
      return to > now && works !== (kind === 'overtime') && (!team || team.groups.includes(group ?? ''));
    });
  });

  constructor() {
    const live = inject(LiveChannel);
    const stop = ['wfm_shift_assignment', 'wfm_offer'].map(entity => live.watch(entity));
    inject(DestroyRef).onDestroy(() => stop.forEach(end => end()));
    merge(live.records, live.notifications).pipe(debounceTime(300), takeUntilDestroyed()).subscribe(() => this.read());
  }

  protected read(): void { this.turn.update(turn => turn + 1); }

  protected given(said: string): void {
    this.giving.set(null);
    this.work.clear();
    this.work.done.set(said);
    this.read();
  }

  /** The first to accept has it and nobody takes it back by themselves, so it is asked once more. */
  protected async accept(offer: Offer): Promise<void> {
    const off = offer.kind === 'vto';
    const when = this.words.when(offer.start, offer.end);
    const agreed = await this.dialogs.confirm({
      title: this.say(off ? 'takeOffTitle' : 'takeHoursTitle'), message: this.say(off ? 'takeOffText' : 'takeHoursText', { when }), confirmText: this.say(off ? 'takeOff' : 'takeHours'),
    });
    if (agreed) await this.work.run(this.words.explained(this.api.accept(offer.id)), this.say(off ? 'tookOff' : 'tookHours', { when }), this.say('taken'));
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.workforce.me.${key}`, values); }
}
