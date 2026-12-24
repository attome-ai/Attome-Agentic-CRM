import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { type PortalPerson, type PortalRole, PortalsService } from './portals.service';

/** Somebody who was just added, the role they are to get and whether they are to be invited. */
export interface NewPortalPerson { person: PortalPerson; role: string | null; invite: boolean }

/** Adds somebody to a portal: with an email, a user name, or both. */
@Component({
  selector: 'xrm-new-portal-person',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal side testId="new-portal-person" [open]="true" [heading]="'portalAdmin.people.add' | translate" (closed)="closed.emit()">
      <form id="new-portal-person" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'portalAdmin.name' | translate }}</span>
          <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="name()" (input)="name.set($any($event.target).value)" /></label>
        <div class="form-row-2">
          <label class="field"><span>{{ 'portalAdmin.people.email' | translate }}</span>
            <input type="email" dir="ltr" autocomplete="off" data-email [value]="email()" (input)="email.set($any($event.target).value)" /></label>
          <label class="field"><span>{{ 'portalAdmin.people.username' | translate }}</span>
            <input dir="ltr" maxlength="64" autocomplete="off" data-username [value]="username()" (input)="username.set($any($event.target).value)" /></label>
        </div>
        <p class="hint">{{ 'portalAdmin.people.either' | translate }}</p>
        <label class="field"><span>{{ 'portalAdmin.people.role' | translate }}</span>
          <select data-role (change)="role.set($any($event.target).value)">
            <option value="">{{ 'portalAdmin.people.noRole' | translate }}</option>
            @for (one of roles(); track one.id) { <option [value]="one.id" [selected]="role() === one.id">{{ one.name }}</option> }
          </select></label>
        <label class="checkbox-row"><input type="checkbox" data-invite-now [disabled]="!email().trim()" [checked]="invite() && !!email().trim()" (change)="invite.set($any($event.target).checked)" />{{ 'portalAdmin.people.invite' | translate }}</label>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-portal-person" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'portalAdmin.people.add' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewPortalPersonComponent {
  private readonly service = inject(PortalsService);

  readonly portal = input.required<string>();
  readonly roles = input.required<readonly PortalRole[]>();
  readonly made = output<NewPortalPerson>();
  readonly closed = output<void>();

  protected readonly work = pageWork();
  protected readonly name = signal('');
  protected readonly email = signal('');
  protected readonly username = signal('');
  protected readonly role = signal('');
  protected readonly invite = signal(true);
  protected readonly ready = computed(() => !!this.name().trim() && !!(this.email().trim() || this.username().trim()));

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const [email, username] = [this.email().trim(), this.username().trim()];
    const done = await this.work.run(this.service.addPerson(this.portal(), { name: this.name().trim(), ...(email && { email }), ...(username && { username }) }));
    if (done) this.made.emit({ person: done.answer, role: this.role() || null, invite: this.invite() && !!email });
  }
}
