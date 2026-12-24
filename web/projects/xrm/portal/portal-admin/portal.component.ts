import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, StatusComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { PortalAccountsComponent } from './portal-accounts.component';
import { PortalErasureComponent } from './portal-erasure.component';
import { PortalPeopleComponent } from './portal-people.component';
import { PortalRolesComponent } from './portal-roles.component';
import { PortalSettingsComponent } from './portal-settings.component';
import { PORTAL, PortalsService } from './portals.service';

const TABS = ['people', 'roles', 'accounts', 'erasure', 'settings'] as const;
/** What is left of a portal nobody signs in to. */
const OPEN_TABS: readonly typeof TABS[number][] = ['settings'];

/** One web portal: its people, what their roles open, and how it is set up. */
@Component({
  selector: 'xrm-portal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, PortalAccountsComponent, PortalErasureComponent, PortalPeopleComponent, PortalRolesComponent, PortalSettingsComponent,
    RouterLink, StatusComponent, TranslatePipe,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="portal()?.name ?? ('portalAdmin.one' | translate)" [lead]="portal()?.description" [crumb]="'portalAdmin.title' | translate" crumbLink="/xrm/admin/portals">
        @if (portal(); as now) {
          <ng-container titleNote>
            <base-status [tone]="now.is_enabled ? 'good' : 'neutral'" [label]="(now.is_enabled ? 'portalAdmin.states.on' : 'portalAdmin.states.off') | translate" />
            <span class="chip">{{ 'portalAdmin.types.' + now.portal_type | translate }}</span>
          </ng-container>
        }
        @if (portal(); as now) {
          @if (now.is_enabled) { <a class="btn" data-open target="_blank" rel="noopener" [href]="'/p/' + now.keyword">{{ 'portalAdmin.open' | translate }}</a> }
          @else { <button type="button" class="btn btn-primary" data-turn-on [disabled]="work.busy()" (click)="turn(true)">{{ 'portalAdmin.turnOn' | translate }}</button> }
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate">
            <a role="menuitem" [routerLink]="'/xrm/entity/' + record + '/form'" [queryParams]="{ id: now.id }">{{ 'portalAdmin.record' | translate }}</a>
            @if (now.is_enabled) {
              <hr role="separator" />
              <button type="button" role="menuitem" class="danger" data-turn-off (click)="turn(false)">{{ 'portalAdmin.turnOff' | translate }}</button>
            }
          </base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (portal(); as now) {
        @if (tabs().length > 1) {
          <div role="tablist" [attr.aria-label]="now.name">
            @for (one of tabs(); track one) {
              <button type="button" role="tab" [id]="'portal-tab-' + one" aria-controls="portal-panel" [attr.data-tab]="one" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'portalAdmin.tab.' + one | translate }}</button>
            }
          </div>
        }
        <div id="portal-panel" role="tabpanel" [attr.aria-label]="'portalAdmin.tab.' + shown() | translate">
          @switch (shown()) {
            @case ('people') { <xrm-portal-people [portal]="now.id" /> }
            @case ('roles') { <xrm-portal-roles [portal]="now" [role]="role()" /> }
            @case ('accounts') { <xrm-portal-accounts [portal]="now.id" /> }
            @case ('erasure') { <xrm-portal-erasure [portal]="now.id" /> }
            @case ('settings') { <xrm-portal-settings [portal]="now" (saved)="reload()" /> }
          }
        </div>
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class PortalComponent {
  private readonly service = inject(PortalsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input.required<string>();
  readonly tab = input<string>();
  readonly role = input<string>();

  protected readonly record = PORTAL;
  private readonly again = signal(0);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.again() }), ({ id }) => this.service.read(id));
  protected readonly portal = computed(() => { const portal = this.found.value(); return portal?.id === this.id() ? portal : undefined; });
  protected readonly tabs = computed(() => (this.portal()?.portal_type === 'anonymous' ? OPEN_TABS : TABS));
  protected readonly shown = computed(() => this.tabs().find(one => one === this.tab()) ?? this.tabs()[0]);
  protected readonly work = pageWork(() => this.reload());

  protected reload(): void { this.again.update(turn => turn + 1); }
  protected show(tab: string): void {
    this.work.clear();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === this.tabs()[0] ? null : tab, role: null }, queryParamsHandling: 'merge' });
  }

  protected async turn(on: boolean): Promise<void> {
    const portal = this.portal();
    if (!portal) return;
    const sure = on || await this.dialogs.confirm({
      title: this.lang.translate('portalAdmin.turnOffTitle', { name: portal.name }), message: this.lang.translate('portalAdmin.turnOffAsk'),
      confirmText: this.lang.translate('portalAdmin.turnOff'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.change(portal, { is_enabled: on }), this.lang.translate(on ? 'portalAdmin.turnedOn' : 'portalAdmin.turnedOff'));
  }
}
