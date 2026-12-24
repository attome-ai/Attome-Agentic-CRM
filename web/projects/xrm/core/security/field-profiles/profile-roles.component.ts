import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';

import { SecurityAdminService } from '../security-admin.service';

/** Gives a field profile to a role, or takes it away from one. */
@Component({
  selector: 'xrm-profile-roles',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    <section class="card field-stack">
      <p class="muted">{{ 'fieldProfiles.rolesLead' | translate }}</p>
      <div class="field"><label for="profile-role">{{ 'fieldProfiles.role' | translate }}</label><xrm-record-picker entity="role" inputId="profile-role" testId="profile-role" (chosen)="role.set($event)" /></div>
      <div class="btn-row">
        <button type="button" class="btn btn-primary" data-give [disabled]="work.busy() || !role()" (click)="turn(true)">{{ 'fieldProfiles.give' | translate }}</button>
        <button type="button" class="btn" data-take [disabled]="work.busy() || !role()" (click)="turn(false)">{{ 'fieldProfiles.take' | translate }}</button>
      </div>
    </section>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ProfileRolesComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);

  readonly profile = input.required<string>();
  protected readonly role = signal<ComboOption | null>(null);
  protected readonly work = pageWork();

  protected async turn(on: boolean): Promise<void> {
    const role = this.role();
    if (!role) return;
    await this.work.run(on ? this.service.assignFieldProfile(this.profile(), role.value) : this.service.unassignFieldProfile(this.profile(), role.value),
      this.lang.translate(on ? 'fieldProfiles.given' : 'fieldProfiles.taken', { role: role.label }));
  }
}
