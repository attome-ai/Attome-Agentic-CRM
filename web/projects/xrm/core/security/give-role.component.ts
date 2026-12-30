import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { StepUpService } from '@attome/base/step-up';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { PeoplePickerComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { concat, toArray } from 'rxjs';

import { SECURITY_FLAGS, SecurityAdminService } from './security-admin.service';

/**
 * Gives somebody a role: to people chosen here when the page names the
 * `role`, or a role chosen here when it names the `person`. `(given)` says
 * how it ended, in words.
 */
@Component({
  selector: 'xrm-give-role',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, PeoplePickerComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-modal testId="give-role" [open]="true" [heading]="(role() ? 'giveRole.toPeople' : 'giveRole.title') | translate" [lead]="lead()" (closed)="closed.emit()">
      <form id="give-role" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (role()) {
          <div class="field"><label for="give-role-people">{{ 'giveRole.people' | translate }}</label><xrm-people-picker required inputId="give-role-people" testId="give-role-people" [(ids)]="people" /></div>
        } @else {
          <div class="field"><label for="give-role-role">{{ 'giveRole.role' | translate }}</label><xrm-record-picker required entity="role" inputId="give-role-role" testId="give-role-role" [(value)]="chosen" /></div>
        }
        @if (dated()) {
          <label class="field"><span>{{ 'giveRole.until' | translate }}</span>
            <input type="date" data-until [min]="tomorrow" [value]="until()" (change)="until.set($any($event.target).value)" /><span class="hint">{{ 'giveRole.untilHint' | translate }}</span></label>
          <label class="field"><span>{{ 'giveRole.reason' | translate }}</span>
            <textarea rows="2" maxlength="1000" dir="auto" data-reason [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
        }
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="give-role" class="btn btn-primary" data-give [disabled]="work.busy() || !ready()">{{ 'giveRole.give' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class GiveRoleComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly stepUp = inject(StepUpService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly role = input<string>();
  readonly person = input<string>();
  /** Who or what it is about, by name. */
  readonly lead = input('');
  readonly given = output<string>();
  readonly closed = output();

  protected readonly tomorrow = addDays(this.format.today(), 1);
  protected readonly dated = computed(() => this.flags.isOn(SECURITY_FLAGS.grantEndDates));
  protected readonly people = signal<readonly string[]>([]);
  protected readonly chosen = signal<string | null>(null);
  protected readonly until = signal('');
  protected readonly reason = signal('');
  protected readonly work = pageWork();
  protected readonly ready = computed(() => (this.role() ? this.people().length > 0 : !!this.chosen()));

  constructor() { this.flags.ensureLoaded(); }

  protected async save(): Promise<void> {
    const [role, person, until] = [this.role() ?? this.chosen(), this.person(), this.until()];
    const people = person ? [person] : this.people();
    if (!role || !people.length) return;
    const body = {
      role_id: role, reason: this.reason().trim() || null,
      // It holds through the chosen day.
      valid_until: this.format.endOf(until),
    };
    const done = await this.work.run(concat(...people.map(id => this.stepUp.run('role_change', () => this.service.assignUserRole(id, body)))).pipe(toArray()));
    if (done) this.given.emit(this.lang.translate(done.answer.some(one => one.approval_pending) ? 'giveRole.waits' : 'giveRole.done', { count: people.length }));
  }
}
