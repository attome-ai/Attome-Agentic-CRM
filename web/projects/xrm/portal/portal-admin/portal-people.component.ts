import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, RowActionsDirective, type Tone, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { concat, last, of } from 'rxjs';

import { type NewPortalPerson, NewPortalPersonComponent } from './new-portal-person.component';
import { type DataCopy, PORTAL_PERSON, type PortalPerson, PortalsService } from './portals.service';

const SIZE = 50;
const TONES: Record<PortalPerson['status'], Tone> = { invited: 'info', active: 'good', disabled: 'neutral' };

/** Who can sign in to a portal, and with which role. */
@Component({
  selector: 'xrm-portal-people',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, ModalComponent, NewPortalPersonComponent, OutcomeComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <div class="section-header"><p class="muted">{{ 'portalAdmin.people.lead' | translate }}</p>
      @if (found.value()?.total) { <button type="button" class="btn btn-primary" data-add-person (click)="adding.set(true)">{{ 'portalAdmin.people.add' | translate }}</button> }</div>
    @if (!moving()) { <base-outcome [work]="work" /> }
    @if (copy(); as made) {
      <p class="notice" data-tone="good" role="status" data-copy><i class="las la-check-circle" aria-hidden="true"></i>{{ 'portalAdmin.people.copied' | translate: { count: rowsOf(made), n: format.number(rowsOf(made)) } }}
        <a routerLink="/xrm/admin/data-protection/dsr" [queryParams]="{ id: made.id }">{{ 'portalAdmin.people.toCopy' | translate }}</a></p>
    }
    <base-data-table testId="portal-people" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [error]="found.error()" (retry)="reload()"
                     [label]="'portalAdmin.tab.people' | translate" [emptyHeading]="'portalAdmin.people.none' | translate" [emptyText]="'portalAdmin.people.noneText' | translate">
      <button emptyAction type="button" class="btn btn-primary" data-add-person (click)="adding.set(true)">{{ 'portalAdmin.people.add' | translate }}</button>
      <ng-template [baseCell]="found.value()?.items" column="role" let-row>
        @if (roleName(row.role_id); as name) { {{ name }} } @else { <span class="muted">{{ 'portalAdmin.people.noRole' | translate }}</span> }
      </ng-template>
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'portalAdmin.people.actions' | translate: { name: row.name }">
          <button type="button" role="menuitem" [attr.data-role]="row.id" (click)="move(row)">{{ 'portalAdmin.people.setRole' | translate }}</button>
          @if (row.status === 'invited' && row.email) { <button type="button" role="menuitem" [attr.data-invite]="row.id" (click)="invite(row)">{{ 'portalAdmin.people.send' | translate }}</button> }
          @if (row.status === 'disabled') { <button type="button" role="menuitem" [attr.data-unblock]="row.id" (click)="block(row, false)">{{ 'portalAdmin.people.unblock' | translate }}</button> }
          @else { <button type="button" role="menuitem" [attr.data-block]="row.id" (click)="block(row, true)">{{ 'portalAdmin.people.block' | translate }}</button> }
          <button type="button" role="menuitem" [attr.data-copy-of]="row.id" (click)="copyOf(row)">{{ 'portalAdmin.people.copy' | translate }}</button>
          <hr role="separator" />
          <button type="button" role="menuitem" class="danger" [attr.data-erase]="row.id" (click)="erase(row)">{{ 'portalAdmin.people.erase' | translate }}</button>
        </base-menu>
      </ng-template>
    </base-data-table>
    @if (adding()) { <xrm-new-portal-person [portal]="portal()" [roles]="roles()" (made)="added($event)" (closed)="adding.set(false)" /> }
    @if (moving(); as person) {
      <base-modal testId="portal-role-of" [open]="true" [heading]="'portalAdmin.people.roleOf' | translate: { name: person.name }" (closed)="moving.set(null)">
        <form id="portal-role-of" class="field-stack" (submit)="$event.preventDefault(); keepRole(person)">
          <label class="field"><span>{{ 'portalAdmin.people.role' | translate }}</span>
            <select data-role-choice (change)="chosen.set($any($event.target).value)">
              <option value="" [selected]="!chosen()">{{ 'portalAdmin.people.noRole' | translate }}</option>
              @for (role of roles(); track role.id) { <option [value]="role.id" [selected]="chosen() === role.id">{{ role.name }}</option> }
            </select></label>
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="moving.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="portal-role-of" class="btn btn-primary" data-save-role [disabled]="work.busy() || chosen() === (person.role_id ?? '')">{{ 'portalAdmin.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class PortalPeopleComponent {
  private readonly service = inject(PortalsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly portal = input.required<string>();

  protected readonly size = SIZE;
  protected readonly page = signal(1);
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ portal: this.portal(), page: this.page(), turn: this.turn() }), ({ portal, page }) => this.service.people(portal, page, SIZE));
  private readonly all = answerTo(() => this.portal(), portal => this.service.roles(portal));
  /** The roles somebody can hold: the one for visitors is nobody's. */
  protected readonly roles = computed(() => this.all.value()?.filter(role => !role.is_visitor) ?? []);
  protected readonly work = pageWork(() => this.reload());
  protected readonly adding = signal(false);
  protected readonly moving = signal<PortalPerson | null>(null);
  protected readonly chosen = signal('');
  protected readonly copy = signal<DataCopy | null>(null);
  protected readonly columns = computed<DataColumn<PortalPerson>[]>(() => {
    const say = (key: string) => this.lang.translate(`portalAdmin.people.${key}`);
    return [
      { key: 'name', label: this.lang.translate('portalAdmin.name'), link: row => `/xrm/entity/${PORTAL_PERSON}/form?id=${row.id}` },
      { key: 'email', label: say('signsIn'), value: row => row.username ?? row.email, note: row => (row.username ? row.email : null) },
      { key: 'role', label: say('role') },
      { key: 'status', label: this.lang.translate('portalAdmin.state'), kind: 'status', value: row => say(`states.${row.status}`), tone: row => TONES[row.status] },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected roleName(id: string | null): string { return this.roles().find(role => role.id === id)?.name ?? ''; }
  protected rowsOf(copy: DataCopy): number { return copy.scopes.reduce((all, one) => all + one.exported_rows, 0); }
  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`portalAdmin.people.${key}`, values); }
  private start(): void { this.work.clear(); this.copy.set(null); }

  /** The person is there; their role and their invitation come after. */
  protected async added({ person, role, invite }: NewPortalPerson): Promise<void> {
    this.adding.set(false);
    this.start();
    const portal = this.portal();
    const name = { name: person.name };
    const rest = concat(role ? this.service.setRole(portal, person.id, role) : of(undefined), invite ? this.service.invite(portal, person.id) : of(undefined)).pipe(last());
    await this.work.run(rest, sent => (sent ? this.say('addedInvited', { ...name, when: this.format.moment(sent.expires_at) }) : this.say('added', name)));
  }

  protected move(person: PortalPerson): void {
    this.start();
    this.chosen.set(person.role_id ?? '');
    this.moving.set(person);
  }

  protected async keepRole(person: PortalPerson): Promise<void> {
    if (await this.work.run(this.service.setRole(this.portal(), person.id, this.chosen() || null), this.say('roleSaved', { name: person.name }))) this.moving.set(null);
  }

  protected async invite(person: PortalPerson): Promise<void> {
    this.start();
    await this.work.run(this.service.invite(this.portal(), person.id), sent => this.say('sent', { when: this.format.moment(sent.expires_at) }));
  }

  protected async block(person: PortalPerson, on: boolean): Promise<void> {
    this.start();
    await this.work.run(this.service.block(this.portal(), person.id, on), this.say(on ? 'blocked' : 'unblocked', { name: person.name }));
  }

  protected async copyOf(person: PortalPerson): Promise<void> {
    this.start();
    const done = await this.work.run(this.service.copyData(this.portal(), person.id));
    if (done) this.copy.set(done.answer);
  }

  protected async erase(person: PortalPerson): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.say('eraseTitle', { name: person.name }), message: this.say('eraseAsk'), confirmText: this.say('erase'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (!sure) return;
    this.start();
    await this.work.run(this.service.erase(this.portal(), person.id), this.say('erased', { name: person.name }));
  }
}
