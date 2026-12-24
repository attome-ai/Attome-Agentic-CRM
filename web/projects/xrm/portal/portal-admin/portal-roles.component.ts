import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, OutcomeComponent, PickListComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { RightConditionWords } from '@attome/xrm/core/entity/list';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { PortalRightComponent } from './portal-right.component';
import { type Portal, PortalWords, PortalsService, type StoredRight, fixedOf } from './portals.service';
import { may } from './right-draft';

/** How many fields a row names; the rest are counted. */
const NAMED = 4;

/** The roles of a portal, and the records each of them opens. Nothing is open by itself. */
@Component({
  selector: 'xrm-portal-roles',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, MessageComponent, ModalComponent, OutcomeComponent, PickListComponent, PortalRightComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <div class="section-header"><p class="muted">{{ 'portalAdmin.roles.lead' | translate }}</p>
      @if (roles.value()?.length) { <button type="button" class="btn" data-new-role (click)="name(null)">{{ 'portalAdmin.roles.new' | translate }}</button> }</div>
    @if (!naming()) { <base-outcome [work]="work" /> }
    @if (roles.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
    @else if (roles.value(); as all) {
      @if (all.length) {
        <div class="with-list">
          <base-pick-list [items]="choices()" [chosen]="open()?.id ?? null" [label]="'portalAdmin.tab.roles' | translate" (picked)="show($event)" />
          <section class="field-stack">
            @if (open(); as role) {
              <div class="section-header"><div class="btn-row-inline"><h2 dir="auto">{{ role.name }}</h2>@if (role.is_visitor) { <span class="chip">{{ 'portalAdmin.roles.visitors' | translate }}</span> }</div>
                <div class="btn-row-inline">
                  @if (view()?.grants?.length) { <button type="button" class="btn btn-primary" data-open-type (click)="edit(null)">{{ 'portalAdmin.right.new' | translate }}</button> }
                  <base-menu icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn" [label]="'portalAdmin.roles.actions' | translate: { name: role.name }">
                    <button type="button" role="menuitem" data-rename (click)="name(role.id, role.name)">{{ 'portalAdmin.roles.rename' | translate }}</button>
                    <hr role="separator" />
                    <button type="button" role="menuitem" class="danger" data-delete-role (click)="drop(role.id, role.name)">{{ 'portalAdmin.roles.delete' | translate }}</button>
                  </base-menu>
                </div></div>
              @if (role.is_visitor) { <p class="hint">{{ 'portalAdmin.roles.visitorsText' | translate }}</p> }
              @if (teamless() && adds()) {
                <p class="notice" data-tone="warning" data-teamless>{{ 'portalAdmin.right.teamless' | translate }} <a [routerLink]="[]" [queryParams]="{ tab: 'settings', role: null }" queryParamsHandling="merge">{{ 'portalAdmin.tab.settings' | translate }}</a></p>
              }
              <base-data-table testId="portal-rights" rowKey="entity" sort="entity" [columns]="columns()" [rows]="view()?.grants" [error]="found.error()" (retry)="reload()" [label]="'portalAdmin.roles.rights' | translate: { name: role.name }"
                               [emptyHeading]="'portalAdmin.roles.closed' | translate" [emptyText]="'portalAdmin.roles.closedText' | translate">
                <button emptyAction type="button" class="btn btn-primary" data-open-type (click)="edit(null)">{{ 'portalAdmin.right.new' | translate }}</button>
                <ng-template [baseRowActions]="view()?.grants" let-row>
                  <button type="button" class="btn btn-sm" [attr.data-change]="row.entity" (click)="edit(row.entity)">{{ 'portalAdmin.change' | translate }}</button>
                  <button type="button" class="btn-text" [attr.data-close]="row.entity" [disabled]="work.busy()" (click)="close(row)">{{ 'portalAdmin.roles.close' | translate }}</button>
                </ng-template>
              </base-data-table>
            }
          </section>
        </div>
      } @else {
        <base-message kind="empty" [heading]="'portalAdmin.roles.none' | translate" [text]="'portalAdmin.roles.noneText' | translate"><button type="button" class="btn btn-primary" data-new-role (click)="name(null)">{{ 'portalAdmin.roles.new' | translate }}</button></base-message>
      }
    } @else { <base-message kind="loading" /> }
    @if (naming(); as now) {
      <base-modal testId="portal-role" [open]="true" [heading]="(now.id ? 'portalAdmin.roles.rename' : 'portalAdmin.roles.new') | translate" (closed)="naming.set(null)">
        <form id="portal-role" class="field-stack" (submit)="$event.preventDefault(); keepName()">
          <label class="field"><span>{{ 'portalAdmin.name' | translate }}</span>
            <input required maxlength="200" dir="auto" autocomplete="off" data-role-name [value]="now.name" (input)="naming.set({ ...now, name: $any($event.target).value })" /></label>
          @if (!now.id && !visitorRole()) {
            <label class="checkbox-row"><input type="checkbox" data-visitors [checked]="now.visitors" (change)="naming.set({ ...now, visitors: $any($event.target).checked })" />{{ 'portalAdmin.roles.forVisitors' | translate }}</label>
            <p class="hint">{{ 'portalAdmin.roles.forVisitorsHint' | translate }}</p>
          }
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="naming.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="portal-role" class="btn btn-primary" data-save-role [disabled]="work.busy() || !now.name.trim()">{{ 'portalAdmin.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
    @if (editing(); as one) {
      @if (view(); as role) { <xrm-portal-right [portal]="portal().id" [role]="role" [type]="one.type" [teamless]="teamless()" (saved)="opened($event)" (closed)="editing.set(null)" /> }
    }
  `,
  styles: ':host { display: grid; gap: .75rem; } h2 { margin: 0; font-size: var(--text-section); }',
})
export class PortalRolesComponent {
  private readonly service = inject(PortalsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  private readonly words = inject(PortalWords);
  private readonly sentences = inject(RightConditionWords);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly portal = input.required<Portal>();
  /** The role that is open; the first one when the address names none. */
  readonly role = input<string>();

  private readonly turn = signal(0);
  protected readonly roles = answerTo(() => ({ portal: this.portal().id, turn: this.turn() }), ({ portal }) => this.service.roles(portal));
  protected readonly open = computed(() => { const all = this.roles.value(); return all?.find(role => role.id === this.role()) ?? all?.[0]; });
  protected readonly found = answerTo(() => { const role = this.open()?.id; return role ? { portal: this.portal().id, role, turn: this.turn() } : null; }, ({ portal, role }) => this.service.role(portal, role));
  protected readonly view = computed(() => { const view = this.found.value(); return view && view.id === this.open()?.id ? view : undefined; });
  protected readonly visitorRole = computed(() => this.roles.value()?.some(role => role.is_visitor) ?? false);
  protected readonly teamless = computed(() => !this.portal().owning_team_ref);
  protected readonly adds = computed(() => this.view()?.grants.some(right => right.can_create) ?? false);
  protected readonly choices = computed(() => this.roles.value()?.map(role => ({
    id: role.id, name: role.name, note: role.is_visitor ? this.say('visitors') : this.lang.translate('portalAdmin.roles.people', { count: role.user_count, n: this.format.number(role.user_count) }),
  })) ?? []);
  protected readonly work = pageWork(() => this.reload());
  protected readonly naming = signal<{ id: string | null; name: string; visitors: boolean } | null>(null);
  protected readonly editing = signal<{ type: string | null } | null>(null);
  protected readonly columns = computed<DataColumn<StoredRight>[]>(() => {
    const say = (key: string) => this.lang.translate(`portalAdmin.right.${key}`);
    return [
      { key: 'entity', label: say('type'), value: right => this.names.label(right.entity), note: right => (right.lookup_fields.length ? this.lang.translate('portalAdmin.right.foundBy', { fields: this.fieldList(right.entity, right.lookup_fields) }) : null) },
      { key: 'may', label: say('may'), value: right => this.format.list(may(right).map(action => this.lang.translate(`rights.operation.${action}`))) || '—' },
      { key: 'which', label: say('which'), value: right => this.which(right) },
      { key: 'fields', label: say('fields'), value: right => this.shown(right), wideOnly: true },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(role: string): void { this.work.clear(); void this.router.navigate([], { relativeTo: this.route, queryParams: { role }, queryParamsHandling: 'merge' }); }
  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`portalAdmin.roles.${key}`, values); }
  private fieldList(type: string, names: readonly string[]): string { return this.format.list(names.map(name => this.fields.of(type, name))); }

  /** Whose records they are, and what else has to be true of them. */
  private which(right: StoredRight): string {
    const linked = right.conditions.flatMap(({ field, value_ref }) => (value_ref ? [this.words.theirs(right.entity, field, value_ref)] : []));
    return this.format.list([...linked, ...fixedOf(right.conditions).map(one => this.sentences.of(right.entity, one))]);
  }
  private shown(right: StoredRight): string {
    const names = right.fields.filter(one => one.can_read || one.can_write).map(one => one.field);
    if (names.length <= NAMED) return this.fieldList(right.entity, names) || this.lang.translate('portalAdmin.right.noField');
    const more = names.length - NAMED + 1;
    return this.lang.translate('portalAdmin.right.moreFields', { fields: names.slice(0, NAMED - 1).map(name => this.fields.of(right.entity, name)).join(this.lang.current() === 'ar' ? '، ' : ', '), count: more, n: this.format.number(more) });
  }

  protected name(id: string | null, name = ''): void { this.work.clear(); this.naming.set({ id, name, visitors: false }); }
  protected edit(type: string | null): void { this.work.clear(); this.editing.set({ type }); }
  protected opened(type: string): void {
    this.editing.set(null);
    this.work.clear();
    this.work.done.set(this.lang.translate('portalAdmin.roles.opened', { type: this.names.label(type) }));
    this.reload();
  }

  protected async keepName(): Promise<void> {
    const now = this.naming();
    if (!now?.name.trim()) return;
    const [portal, name] = [this.portal().id, now.name.trim()];
    const taken = this.say('taken');
    if (now.id) {
      if (await this.work.run(this.service.renameRole(portal, now.id, name), this.say('renamed', { name }), taken)) this.naming.set(null);
      return;
    }
    const done = await this.work.run(this.service.addRole(portal, name, now.visitors), this.say('added', { name }), taken);
    if (!done) return;
    this.naming.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { role: done.answer.id }, queryParamsHandling: 'merge' });
  }

  protected async drop(id: string, name: string): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.say('deleteTitle', { name }), message: this.say('deleteAsk'), confirmText: this.say('delete'), cancelText: this.lang.translate('work.keep'), variant: 'danger' });
    if (!sure) return;
    if (await this.work.run(this.service.dropRole(this.portal().id, id), this.say('deleted', { name }), this.say('inUse'))) void this.router.navigate([], { relativeTo: this.route, queryParams: { role: null }, queryParamsHandling: 'merge' });
  }

  protected async close(right: StoredRight): Promise<void> {
    const role = this.open();
    const type = { type: this.names.label(right.entity) };
    if (!role) return;
    const sure = await this.dialogs.confirm({
      title: this.say('closeTitle', type), message: this.say('closeAsk', { ...type, role: role.name }), confirmText: this.say('close'), cancelText: this.lang.translate('work.keep'), variant: 'warning',
    });
    if (sure) await this.work.run(this.service.close(this.portal().id, role.id, right.entity), this.say('closedNow', type));
  }
}
