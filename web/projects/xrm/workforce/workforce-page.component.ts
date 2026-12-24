import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';
import { AdherenceNowComponent } from './planner/adherence-now.component';
import { GroupMeasuresComponent } from './planner/group-measures.component';
import { PlannedSchedulesComponent } from './planner/planned-schedules.component';
import { StaffingOffersComponent } from './planner/staffing-offers.component';
import { SwapRequestsComponent } from './planner/swap-requests.component';
import { WorkforceApiService } from './workforce-api.service';

const TABS = ['schedules', 'swaps', 'intraday', 'adherence', 'kpis'] as const;

/**
 * Planning a team's work: its schedules, the swaps that wait for a planner,
 * what is proposed during the day, who keeps to the schedule and how it went.
 * The planning group and the tab stand in the address, as a measure's own link has them.
 */
@Component({
  selector: 'xrm-workforce-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddRecordComponent, AdherenceNowComponent, AppMissingComponent, GroupMeasuresComponent, MessageComponent, PageHeaderComponent, PlannedSchedulesComponent, RouterLink,
    StaffingOffersComponent, SwapRequestsComponent, TranslatePipe,
  ],
  template: `
    <section class="page-stack" data-testid="workforce-page">
      <base-page-header [heading]="'xrm.workforce.title' | translate" [lead]="'xrm.workforce.lead' | translate">
        @if (chosen(); as now) {
          <a class="btn" routerLink="/xrm/entity/wfm_planning_group/form" [queryParams]="{ id: now.id }">{{ 'xrm.workforce.openGroup' | translate }}</a>
          @if (shown() === 'schedules' && mayPlan()) { <button type="button" class="btn" data-testid="plan" (click)="planning.set(true)">{{ 'xrm.workforce.plan.open' | translate }}</button> }
        }
      </base-page-header>

      @if (groups.problem()?.kind === 'not_found') { <xrm-app-missing /> }
      @else if (groups.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (groups.value(); as all) {
        @if (chosen(); as now) {
          <div class="filter-bar">
            <label class="inline-field"><span>{{ 'xrm.workforce.group' | translate }}</span>
              <select data-testid="workforce-group" (change)="go({ group: $any($event.target).value, schedule: null })">
                @for (one of all; track one.id) { <option [value]="one.id" [selected]="one.id === now.id">{{ one.name || ('names.unnamed' | translate) }}</option> }
              </select>
            </label>
          </div>
          <div role="tablist" [attr.aria-label]="'xrm.workforce.title' | translate">
            @for (one of tabs; track one) {
              <button type="button" role="tab" [id]="'workforce-' + one" aria-controls="workforce-panel" [attr.aria-selected]="shown() === one" (click)="open(one)">{{ 'xrm.workforce.tabs.' + one | translate }}</button>
            }
          </div>
          <div role="tabpanel" id="workforce-panel" [attr.aria-labelledby]="'workforce-' + shown()">
            @switch (shown()) {
              @case ('schedules') { <xrm-planned-schedules [group]="now.id" [schedule]="schedule()" [mayPlan]="mayPlan()" [mayChange]="mayChange()" [(planning)]="planning" /> }
              @case ('swaps') { <xrm-swap-requests [group]="now.id" [mayDecide]="mayDecide()" /> }
              @case ('intraday') { <xrm-staffing-offers [group]="now" [maySend]="maySend()" /> }
              @case ('adherence') { <xrm-adherence-now [group]="now.id" /> }
              @case ('kpis') { <xrm-group-measures [group]="now.id" (opened)="open($event)" /> }
            }
          </div>
        } @else {
          <base-message kind="empty" icon="las la-users-cog" data-testid="no-groups" [heading]="'xrm.workforce.noGroups' | translate" [text]="'xrm.workforce.noGroupsText' | translate">
            <xrm-add-record entity="wfm_planning_group" main>{{ 'xrm.workforce.addGroup' | translate }}</xrm-add-record>
          </base-message>
        }
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class WorkforcePageComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly access = inject(AccessService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly group = input<string>();
  readonly tab = input<string>();
  readonly schedule = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'schedules');
  protected readonly planning = signal(false);

  protected readonly turn = signal(0);
  protected readonly groups = answerTo(() => this.turn() + 1, () => this.api.groups());
  /** The planning group the address names, or else the first one. */
  protected readonly chosen = computed(() => { const all = this.groups.value() ?? []; return all.find(one => one.id === this.group()) ?? all.at(0) ?? null; });

  private readonly ready = toSignal(this.access.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayPlan = computed(() => this.may('wfm_schedule.create'));
  protected readonly mayChange = computed(() => this.may('wfm_schedule.update'));
  protected readonly mayDecide = computed(() => this.may('wfm_swap_request.update'));
  protected readonly maySend = computed(() => this.may('wfm_offer.update'));

  protected open(tab: string): void { this.go({ tab: tab === 'schedules' ? null : tab }); }

  protected go(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  private may(right: string): boolean { return this.ready() && this.access.hasPrivilege(right); }
}
