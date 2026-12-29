import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { ApiError, TranslatePipe } from '@attome/base';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { EntityRecordResponse, Outcome, RecordTabId, XrmFormTabDef } from '@attome/xrm/core/entity';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';
import { Observable } from 'rxjs';
import { ServiceHandoffCardComponent } from '../../handoff/service-handoff-card.component';
import { PauseClockComponent } from '../../sla/pause-clock/pause-clock.component';
import { SlaBadgeComponent } from '../../sla/sla-badge/sla-badge.component';
import { TicketClock, isSolved } from '../../sla/sla-status';
import { SlaPauseReason, SlaRecalculation, SlaService } from '../../sla/sla.service';

/** What everything about a record has that a ticket carries. */
export const TICKET_RECORD_TABS: readonly RecordTabId[] = [
  'documents', 'communications', 'notes', 'activities', 'relationships', 'timeline', 'history',
];

/** What only a disturbance of a service needs. */
const INCIDENT = [
  'severity', 'major', 'major_incident_manager', 'detected_at', 'declared_at', 'mitigated_at', 'restored_at', 'oncall_schedule_ref',
  'status_incident_ref', 'bridge_url', 'root_cause', 'contributing_factors',
];
const SOLUTION = ['resolution_code', 'resolution_article_ref', 'csat_score'];

/**
 * The form of a ticket: what is asked, who works on it, its time target, and
 * the incident and the solution once there is something to say about them. The
 * fields that apps add (the customer, the entitlement, the configuration item)
 * stand where they belong and are left out where the app is not installed.
 *
 * The time left stands beside the ticket's name, and its clock is paused and
 * started again from "More". Both read the saved ticket: the server works the
 * due time out.
 */
@Component({
  selector:   'attome-service-ticket-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormSectionComponent, PauseClockComponent, ReactiveFormsModule, ServiceHandoffCardComponent, SlaBadgeComponent, TranslatePipe,
    XrmBaseFormComponent, XrmTabDirective,
  ],
  templateUrl: './service-ticket-form.component.html',
})
export class ServiceTicketFormComponent extends EngineFormBase {
  private readonly sla = inject(SlaService);
  private readonly destroy = inject(DestroyRef);

  protected readonly outcome = signal<Outcome | null>(null);
  /** The ticket's clock; null when it has none or this person may not see it. */
  protected readonly clock = signal<TicketClock | null>(null);
  protected readonly askingReason = signal(false);
  protected readonly busy = signal(false);

  protected readonly request = computed(() => [
    'title', ...(this.isEdit() ? ['ticket_number'] : []), 'requester_id', 'customer_ref', 'employee_ref', 'hr_offering_ref', 'category',
    'ticket_type', 'channel', 'ci_ref', 'is_confidential', 'description', 'confidential_notes',
  ]);
  protected readonly work = [
    'status', 'priority', 'urgency', 'impact', 'assignee_id', 'work_queue_ref', 'queue_id', 'entitlement_ref', 'parent_ticket_id',
    'linked_project_id',
  ];
  protected readonly target = [
    'sla_policy_id', 'resolution_due_at', 'claimed_at', 'resolved_at', 'escalation_level', 'escalated_at', 'supplier_vendor_id',
    'supplier_target_minutes',
  ];
  protected readonly incident = computed(() => this.recordValue()['ticket_type'] === 'incident' || this.anyFilled(INCIDENT) ? INCIDENT : []);
  protected readonly solution = computed(() => this.isEdit() && (isSolved(this.recordValue()) || this.anyFilled(SOLUTION)) ? SOLUTION : []);

  /** What can be done with the clock now: nothing while the ticket is being changed or once it is solved. */
  protected readonly offers = computed(() => {
    const ticket = this.savedValues();
    const open = this.reading() && !isSolved(ticket);
    const running = open && !!ticket['sla_policy_id'];
    const state = this.clock()?.state;
    return { set: open, pause: running && state !== 'paused', resume: running && state !== 'running' };
  });

  /** Why the ticket has a target and no due time; null while nothing is wrong. */
  protected readonly noDueTime = computed(() => {
    const ticket = this.savedValues();
    if (ticket['sla_calculation_status'] !== 'unresolved' || isSolved(ticket)) return null;
    return this.whyNoDueTime(ticket['sla_unresolved_reason']);
  });

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      ...recordTabDefs(this.name(), key => this.lang.translate(key), TICKET_RECORD_TABS),
    ];
  }

  /** The clock changes with the ticket's status, so it is read again with every copy of the ticket. */
  protected override onRecordLoaded(record: EntityRecordResponse): void {
    this.sla.clock(record.id).pipe(takeUntilDestroyed(this.destroy)).subscribe(clock => this.clock.set(clock));
  }

  /** A hand-off changes who the ticket is with; unsaved work on it stays. */
  protected handedOver(): void {
    if (!this.dirty()) this.reload();
  }

  protected setTarget(): void {
    this.run(this.sla.applyPolicy(this.ticketId()), set =>
      set ? { tone: 'good', text: this.lang.translate('serviceSla.notice.applied') } : { tone: 'info', text: this.lang.translate('serviceSla.notice.noPolicy') });
  }

  protected pause(reason: SlaPauseReason | null): void {
    this.askingReason.set(false);
    if (reason) this.run(this.sla.pauseClock(this.ticketId(), reason), () => this.done('paused'));
  }

  protected resume(): void {
    this.run(this.sla.resumeClock(this.ticketId()), () => this.done('resumed'));
  }

  protected recalculate(): void {
    this.run(this.sla.recalculate(this.ticketId()), (answer: SlaRecalculation) =>
      answer.sla_calculation_status === 'unresolved'
        ? { tone: 'danger', text: this.whyNoDueTime(answer.sla_unresolved_reason) }
        : this.done(answer.recalculated ? 'recalculated' : 'nothingToRecalculate'));
  }

  private ticketId(): string {
    return this.id() ?? '';
  }

  private done(what: string): Outcome {
    return { tone: 'good', text: this.lang.translate(`serviceSla.notice.${what}`) };
  }

  private whyNoDueTime(reason: unknown): string {
    const known = typeof reason === 'string' && reason ? reason : 'calculation_failed';
    return this.lang.translate('serviceSla.unresolved', { reason: this.lang.translate(`serviceSla.reason.${known}`) });
  }

  private anyFilled(names: readonly string[]): boolean {
    return this.fieldsIn(names).some(field => field.field_type !== 'bool' && !isEmptyFieldValue(this.recordValue()[field.name]));
  }

  /** Does it, says what came of it and reads the ticket again. */
  private run<T>(call: Observable<T>, said: (answer: T) => Outcome): void {
    if (this.busy()) return;
    this.busy.set(true);
    call.subscribe({
      next: answer => {
        this.busy.set(false);
        this.outcome.set(said(answer));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.outcome.set({ tone: 'danger', text: e.kind === 'conflict' ? this.lang.translate('serviceSla.busy') : this.lang.errorText(e) });
      },
    });
  }
}
