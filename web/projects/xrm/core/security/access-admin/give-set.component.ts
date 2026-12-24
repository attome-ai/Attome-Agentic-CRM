import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { SECURITY_FLAGS, SecurityAdminService } from '@attome/xrm/core/security';
import { concat, toArray } from 'rxjs';

const TO = ['people', 'teams'] as const;

/** Gives a permission set to people or to teams. */
@Component({
  selector: 'xrm-give-set',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, PeoplePickerComponent, TranslatePipe],
  template: `
    <base-modal testId="give-set" [open]="true" [heading]="'permissionSets.give' | translate" [lead]="name()" (closed)="closed.emit()">
      <form id="give-set" class="field-stack" (submit)="$event.preventDefault(); save()">
        <div class="seg" role="group" [attr.aria-label]="'permissionSets.to' | translate">
          @for (one of kinds; track one) { <button type="button" [attr.data-to]="one" [attr.aria-pressed]="to() === one" (click)="to.set(one)">{{ 'permissionSets.' + one | translate }}</button> }
        </div>
        @if (to() === 'people') { <xrm-people-picker testId="give-set-people" [label]="'permissionSets.people' | translate" [(ids)]="people" /> }
        @else { <xrm-people-picker entity="team" testId="give-set-teams" [label]="'permissionSets.teams' | translate" [(ids)]="teams" /> }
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
        <button type="submit" form="give-set" class="btn btn-primary" data-give [disabled]="work.busy() || !chosen().length">{{ 'giveRole.give' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class GiveSetComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly format = inject(LocalFormat);

  readonly set = input.required<string>();
  readonly name = input('');
  readonly given = output();
  readonly closed = output();

  protected readonly kinds = TO;
  protected readonly to = signal<(typeof TO)[number]>('people');
  protected readonly tomorrow = addDays(this.format.today(), 1);
  protected readonly dated = computed(() => this.flags.isOn(SECURITY_FLAGS.grantEndDates));
  protected readonly people = signal<readonly string[]>([]);
  protected readonly teams = signal<readonly string[]>([]);
  protected readonly chosen = computed(() => (this.to() === 'people' ? this.people() : this.teams()));
  protected readonly until = signal('');
  protected readonly reason = signal('');
  protected readonly work = pageWork();

  constructor() { this.flags.ensureLoaded(); }

  protected async save(): Promise<void> {
    const [chosen, until, people] = [this.chosen(), this.until(), this.to() === 'people'];
    if (!chosen.length) return;
    // It holds through the chosen day.
    const about = { ends_at: this.format.endOf(until), reason: this.reason().trim() || null };
    if (await this.work.run(concat(...chosen.map(id => this.service.assignPermissionSet(this.set(), { ...about, ...(people ? { user_id: id } : { team_id: id }) }))).pipe(toArray()))) this.given.emit();
  }
}
