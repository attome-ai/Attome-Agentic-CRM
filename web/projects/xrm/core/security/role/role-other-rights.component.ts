import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { answerTo } from '@attome/xrm/core/query/data';

import { NO_RIGHTS } from '../rights/levels';
import { OtherRightsComponent } from '../rights/other-rights.component';
import { RoleRightsService } from '../rights/role-rights.service';
import { SecurityAdminService } from '../security-admin.service';

/** What a role may do besides working with records. */
@Component({
  selector: 'xrm-role-other-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OtherRightsComponent],
  template: `<xrm-other-rights [rights]="rights.value()" [catalog]="catalog.value()" [error]="rights.error() ?? catalog.error()" [save]="save" (changed)="turn.set(turn() + 1)" />`,
})
export class RoleOtherRightsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly roles = inject(RoleRightsService);

  readonly role = input.required<string>();

  protected readonly turn = signal(0);
  protected readonly catalog = answerTo(() => 1, () => this.service.listPrivileges());
  protected readonly rights = answerTo(() => ({ role: this.role(), turn: this.turn() }), ({ role }) => this.roles.read(role));
  protected readonly save = (code: string, on: boolean) => this.roles.turn(this.role(), this.rights.value() ?? NO_RIGHTS, code, on);
}
