import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, PageHeaderComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { SessionWords } from '@attome/xrm/core/access/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { type AdminSessionItem, SecurityAdminService } from './security-admin.service';

const SIZE = 50;

/** Who is signed in, and where; `?person=` or `?role=` narrows it, and all of their sessions can then be ended at once. */
@Component({
  selector: 'xrm-sessions-admin',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, OutcomeComponent, PageHeaderComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'sessionsAdmin.title' | translate" [lead]="'sessionsAdmin.lead' | translate">
        @if (found.value()?.total) {
          @if (person()) { <button type="button" class="btn btn-danger" data-end-person [disabled]="work.busy()" (click)="endPerson()">{{ 'sessionsAdmin.endPerson' | translate }}</button> }
          @else if (role()) { <button type="button" class="btn btn-danger" data-end-role [disabled]="work.busy()" (click)="endRole()">{{ 'sessionsAdmin.endRole' | translate }}</button> }
        }
      </base-page-header>
      <base-outcome [work]="work" />
      <base-data-table testId="sessions" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                       [error]="found.error()" (retry)="reload()" [label]="'sessionsAdmin.title' | translate" [emptyHeading]="'sessionsAdmin.none' | translate">
        <ng-container tableFilter>
          <xrm-record-picker class="search" testId="sessions-person" [label]="'sessionsAdmin.person' | translate" [placeholder]="'sessionsAdmin.everybody' | translate"
                             [value]="person() ?? null" (valueChange)="narrow({ person: $event, role: null })" />
          <select data-role [attr.aria-label]="'sessionsAdmin.role' | translate" (change)="narrow({ role: $any($event.target).value || null, person: null })">
            <option value="" [selected]="!role()">{{ 'sessionsAdmin.everyRole' | translate }}</option>
            @for (one of roles.value(); track one.id) { <option [value]="one.id" [selected]="role() === one.id">{{ types.shipped(one.name) }}</option> }
          </select>
        </ng-container>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          <button type="button" class="btn-text" [attr.data-end]="row.id" [disabled]="work.busy()" (click)="end(row)">{{ 'sessionsAdmin.end' | translate }}</button>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class SessionsAdminComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly sessions = inject(SessionWords);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly types = inject(EntityNames);

  readonly person = input<string>();
  readonly role = input<string>();

  protected readonly size = SIZE;
  private readonly turn = signal(0);
  protected readonly page = linkedSignal({ source: () => `${this.person()}|${this.role()}`, computation: () => 1 });
  protected readonly found = answerTo(
    () => ({ person: this.person(), role: this.role(), page: this.page(), turn: this.turn() }),
    ({ person, role, page }) => (person ? this.service.listUserSessions(person, page, SIZE) : this.service.listSessions(role, page, SIZE)),
  );
  protected readonly roles = answerTo(() => 1, () => this.service.listRoles());
  protected readonly work = pageWork(() => this.reload());

  protected readonly columns = computed<DataColumn<AdminSessionItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`sessionsAdmin.${key}`);
    return [
      { key: 'person', label: say('person'), value: row => this.nameOf(row), link: row => `/xrm/entity/user_account/form?id=${row.user_id}` },
      { key: 'device', label: say('device'), value: row => this.sessions.device(row.device_label), note: row => (row.client_kind === 'web' ? null : say(`client.${row.client_kind}`)) },
      { key: 'method', label: say('method'), value: row => this.sessions.method(row.sign_in_method) },
      { key: 'created_at', label: say('since'), kind: 'moment' },
      { key: 'last_activity_at', label: say('lastActive'), kind: 'ago' },
    ];
  });

  private nameOf(row: AdminSessionItem): string { return this.names.record(PERSON, row.user_id) || row.user_email || this.lang.translate('names.unnamed'); }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected narrow(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  private asks(title: string, message: string): Promise<boolean> {
    return this.dialogs.confirm({ title, message, confirmText: this.lang.translate('sessionsAdmin.endNow'), cancelText: this.lang.translate('work.keep'), variant: 'danger' });
  }

  protected async end(row: AdminSessionItem): Promise<void> {
    const what = { name: this.nameOf(row), device: this.sessions.device(row.device_label) };
    if (await this.asks(this.lang.translate('sessionsAdmin.endTitle'), this.lang.translate('sessionsAdmin.endAsk', what))) {
      await this.work.run(this.service.endSession(row.id), this.lang.translate('sessionsAdmin.ended', what));
    }
  }

  protected async endPerson(): Promise<void> {
    const id = this.person();
    if (!id) return;
    const name = this.names.record(PERSON, id) || this.lang.translate('names.person');
    if (await this.asks(this.lang.translate('sessionsAdmin.endPerson'), this.lang.translate('sessionsAdmin.endPersonAsk', { name }))) {
      await this.work.run(this.service.revokeUserSessions(id), this.lang.translate('sessionsAdmin.endedPerson', { name }));
    }
  }

  protected async endRole(): Promise<void> {
    const id = this.role();
    if (!id) return;
    const role = this.roles.value()?.find(one => one.id === id);
    if (await this.asks(this.lang.translate('sessionsAdmin.endRole'), this.lang.translate('sessionsAdmin.endRoleAsk', { role: role ? this.types.shipped(role.name) : '' }))) {
      await this.work.run(this.service.revokeRoleSessions(id), ended => this.lang.translate(ended.queued ? 'sessionsAdmin.endingRole' : 'sessionsAdmin.endedRole', { count: ended.ended_users, n: ended.ended_users }));
    }
  }
}
