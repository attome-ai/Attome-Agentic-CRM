import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';

import { SECURITY_FLAGS } from './security-admin.service';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';

interface SecurityAdminLink {
  path:  string[];
  title: string;
  desc:  string;
  group: string;
  /** Q10-T12: `title` and `desc` are catalog keys. */
  i18n?: boolean;
  /** Q10-T12: shown only with this feature switch on. */
  flag?: string;
}

/// Landing page for the RLS/team/share administration UI (item 19). Ties
/// together every security admin screen — the pre-existing ones
/// (privilege grants, role privileges, field-security profiles, MFA, my
/// access) and this pass's additions (role access levels, user access,
/// teams, record shares) — and explains the three views the backend
/// (D-133/D-134) draws a hard line between: Configured, Effective, and
/// Record-specific. The backend remains the sole authority on all three;
/// nothing here reimplements `attome_security::rls_predicate` or the resolver.
@Component({
  selector:   'attome-security-admin-overview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShippedNamePipe, RouterLink, TranslatePipe],
  styleUrls:  ['../../styles/admin-page.css'],
  template: `

    <div class="page-header">
      <div>
        <h2>{{ 'securityOverview.title' | translate }}</h2>
        <p class="subtitle">
          {{ 'securityOverview.subtitle' | translate }}
        </p>
      </div>
    </div>

    <div class="card">
      <h3>{{ 'securityOverview.threeViews' | translate }}</h3>
      <p>
        <strong>{{ 'securityOverview.configured' | translate }}</strong>
        {{ 'securityOverview.configuredDesc' | translate }}
        <strong>{{ 'securityOverview.effective' | translate }}</strong>
        {{ 'securityOverview.effectiveDesc' | translate }}
        <strong>{{ 'securityOverview.recordSpecific' | translate }}</strong>
        {{ 'securityOverview.recordSpecificDesc' | translate }}
      </p>
    </div>

    <div class="card">
      <h3>{{ 'securityOverview.knownLimitation' | translate }}</h3>
      <p class="warn-msg">
        {{ 'securityOverview.expiryNote' | translate }}
      </p>
    </div>

    @for (group of groups; track group) {
      <div class="card">
        <h3>{{ group | shippedName }}</h3>
        <div class="table-wrap">
          <table>
            <tbody>
              @for (l of linksIn(group); track l.title) {
                <tr>
                  <td style="width: 220px">
                    <a class="cell-link" [routerLink]="l.path">{{ l.i18n ? (l.title | translate) : (l.title | shippedName) }}</a>
                  </td>
                  <td class="cell-muted">{{ l.i18n ? (l.desc | translate) : (l.desc | shippedName) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    }
  `,
})
export class SecurityAdminOverviewComponent {
  private readonly flags = inject(FeatureFlagsService);

  private readonly links: SecurityAdminLink[] = [
    { group: 'Roles', title: 'Roles', desc: 'The unified Role form — privilege grants, record access, assignments, and notes for one role.', path: ['/xrm/core/role/list'] },
    { group: 'Roles', title: 'Role Access Levels', desc: 'How far a role\'s read/write/delete reach extends, per entity (None/Team/Business Unit/Global).', path: ['/xrm/admin/security/role-entity-access'] },
    { group: 'Roles', title: 'securityOverview.roleTemplates', desc: 'securityOverview.roleTemplatesDesc', path: ['/xrm/admin/security/role-templates'], i18n: true },
    { group: 'Roles', title: 'securityOverview.permissionSets', desc: 'securityOverview.permissionSetsDesc', path: ['/xrm/admin/security/permission-sets'], i18n: true, flag: SECURITY_FLAGS.permissionSets },
    { group: 'Roles', title: 'securityOverview.roleConflicts', desc: 'securityOverview.roleConflictsDesc', path: ['/xrm/admin/security/role-conflicts'], i18n: true, flag: SECURITY_FLAGS.roleConflicts },
    { group: 'Roles', title: 'Field Security Profiles', desc: 'Per-field read grants for sensitive attributes, assigned to roles.', path: ['/xrm/admin/security/field-profiles'] },
    { group: 'Users', title: 'User Access', desc: 'Direct role assignment, business-unit membership, and effective access preview for one user.', path: ['/xrm/admin/security/users'] },
    { group: 'Users', title: 'Privileges', desc: 'The full privilege catalog — every key a role or user grant can assign.', path: ['/xrm/core/privilege/list'] },
    { group: 'Users', title: 'My Access', desc: 'What the current session is authorized to do.', path: ['/xrm/admin/security/whoami'] },
    { group: 'Users', title: 'MFA', desc: 'Manage your own two-factor enrollment.', path: ['/xrm/admin/security/mfa'] },
    { group: 'Teams', title: 'Teams', desc: 'Browse and edit team records.', path: ['/xrm/core/team/list'] },
    { group: 'Sharing', title: 'Record Shares', desc: 'Per-record shares/denies, entity-wide default shares, and owner reassignment.', path: ['/xrm/admin/security/record-shares'] },
  ];

  readonly groups = ['Roles', 'Users', 'Teams', 'Sharing'];

  constructor() {
    this.flags.ensureLoaded();
  }

  linksIn(group: string): SecurityAdminLink[] {
    const on = this.flags.flags();
    return this.links.filter(l => l.group === group && (!l.flag || on[l.flag] === true));
  }
}
