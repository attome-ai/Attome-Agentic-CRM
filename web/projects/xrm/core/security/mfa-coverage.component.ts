import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, inRow } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { type MfaCoverageRow, type MfaCoverageSummary, SecurityAdminService } from './security-admin.service';

const HERE = '/xrm/admin/security/mfa-coverage';

/** Who confirms their sign-in with a second step, by role and by person; `?role=` and `?without=1` narrow the people. */
@Component({
  selector: 'xrm-mfa-coverage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'mfaCoverage.title' | translate" [lead]="'mfaCoverage.lead' | translate" />
      <base-data-table testId="step-roles" rowKey="role_id" sort="role" [columns]="roleColumns()" [rows]="summary.value()" [error]="summary.error()" (retry)="reload()"
                       [label]="'mfaCoverage.byRole' | translate" [emptyHeading]="'mfaCoverage.noneAtAll' | translate" />
      <h2>{{ 'mfaCoverage.people' | translate }}</h2>
      <base-data-table testId="step-people" rowKey="user_id" [columns]="columns()" [rows]="people.value()" [error]="people.error()" (retry)="reload()"
                       [label]="'mfaCoverage.people' | translate" [emptyHeading]="(without() ? 'mfaCoverage.everybodyHas' : 'mfaCoverage.noneSuch') | translate">
        <ng-container tableFilter>
          <select data-role [attr.aria-label]="'mfaCoverage.role' | translate" (change)="narrow({ role: $any($event.target).value || null })">
            <option value="" [selected]="!role()">{{ 'mfaCoverage.everyRole' | translate }}</option>
            @for (one of roles.value(); track one.id) { <option [value]="one.id" [selected]="role() === one.id">{{ types.shipped(one.name) }}</option> }
          </select>
          <label class="checkbox-row"><input type="checkbox" data-without [checked]="!!without()" (change)="narrow({ without: $any($event.target).checked ? '1' : null })" />{{ 'mfaCoverage.onlyWithout' | translate }}</label>
        </ng-container>
        <ng-template [baseCell]="people.value()" column="factors" let-row>
          @if (row.factors.length) {
            <span class="cell-body"><span>{{ steps(row) }}</span>
              @if (row.admin_missing_phishing_resistant) { <span class="cell-muted" data-passkey>{{ 'mfaCoverage.needsPasskey' | translate }}</span> }</span>
          } @else { <base-status data-none [tone]="row.is_admin ? 'danger' : 'warning'" [label]="'mfaCoverage.none' | translate" /> }
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class MfaCoverageComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly types = inject(EntityNames);

  readonly role = input<string>();
  readonly without = input<string>();

  private readonly turn = signal(0);
  protected readonly summary = answerTo(() => this.turn() + 1, () => this.service.mfaCoverageSummary());
  protected readonly roles = answerTo(() => 1, () => this.service.listRoles());
  protected readonly people = answerTo(
    () => ({ roleId: this.role(), missingOnly: !!this.without(), turn: this.turn() }),
    ({ roleId, missingOnly }) => this.service.mfaCoverage({ roleId, missingOnly }),
  );

  protected readonly roleColumns = computed<DataColumn<MfaCoverageSummary>[]>(() => {
    const say = (key: string) => this.lang.translate(`mfaCoverage.${key}`);
    const without = ({ role_id, without_mfa }: MfaCoverageSummary) => (role_id && without_mfa ? `${HERE}?role=${role_id}&without=1` : null);
    return [
      { key: 'role', label: say('role'), value: row => (row.role ? this.types.shipped(row.role) : say('noRole')) },
      { key: 'users', label: say('count'), kind: 'number' },
      { key: 'with_totp', label: say('withApp'), kind: 'number' },
      { key: 'without_mfa', label: say('without'), kind: 'number', link: without },
    ];
  });

  protected readonly columns = computed<DataColumn<MfaCoverageRow>[]>(() => {
    const say = (key: string) => this.lang.translate(`mfaCoverage.${key}`);
    return [
      {
        key: 'person', label: say('person'), value: row => this.names.record(PERSON, row.user_id) || row.email, note: row => (row.is_admin ? say('admin') : null),
        link: row => `/xrm/entity/user_account/form?id=${row.user_id}`,
      },
      { key: 'roles', label: say('roles'), value: row => inRow(row.roles.map(role => this.types.shipped(role)), this.lang) },
      { key: 'factors', label: say('steps'), value: row => this.steps(row) || say('none') },
    ];
  });

  /** The person's second steps in words. */
  protected steps(row: MfaCoverageRow): string { return this.format.list(row.factors.map(factor => this.lang.translate(`roleForm.mfa.factor.${factor}`))); }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected narrow(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }
}
