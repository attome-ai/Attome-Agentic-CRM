import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { SECURITY_FLAGS, SecurityAdminService } from '../security-admin.service';
import { RecordRightsComponent } from './record-rights.component';
import { RoleRightsService } from './role-rights.service';
import type { RightsChange } from './type-rights.component';

/** What one role may do with each record type, and how far. */
@Component({
  selector: 'xrm-role-record-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordRightsComponent, TranslatePipe],
  template: `
    @if (everything()) { <p class="notice" data-tone="info" data-everything><i class="las la-info-circle" aria-hidden="true"></i>{{ 'rights.everything' | translate }}</p> }
    <xrm-record-rights owns conditions [below]="below()" [rights]="rights.value()" [known]="known()" [error]="rights.error() ?? catalog.error()" [save]="save" (changed)="turn.set(turn() + 1)">
      <ng-content select="[rightsFilter]" ngProjectAs="[rightsFilter]" />
    </xrm-record-rights>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class RoleRecordRightsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly roles = inject(RoleRightsService);
  private readonly flags = inject(FeatureFlagsService);

  readonly role = input.required<string>();

  protected readonly turn = signal(0);
  protected readonly catalog = answerTo(() => 1, () => this.service.listPrivileges());
  protected readonly known = computed<ReadonlySet<string>>(() => new Set(this.catalog.value()?.map(one => one.key)));
  protected readonly rights = answerTo(() => ({ role: this.role(), turn: this.turn() }), ({ role }) => this.roles.read(role));
  protected readonly everything = computed(() => this.rights.value()?.granted.has('system.admin') === true);
  protected readonly below = computed(() => this.flags.isOn(SECURITY_FLAGS.childUnits));

  constructor() { this.flags.ensureLoaded(); }

  protected readonly save = (change: RightsChange) => this.roles.save(this.role(), this.rights.value() ?? { granted: new Map(), levels: new Map(), follows: false }, change);
}
