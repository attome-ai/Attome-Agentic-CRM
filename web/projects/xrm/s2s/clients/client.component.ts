import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, StatusComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON } from '@attome/xrm/core/shipped-names';
import { catchError, forkJoin, of, switchMap } from 'rxjs';

import { ClientKeysComponent } from './client-keys.component';
import { ClientRequestsComponent } from './client-requests.component';
import { ClientRightsComponent } from './client-rights.component';
import { ClientSettingsComponent } from './client-settings.component';
import { STATE_TONES } from './clients.component';
import { IntegrationClientsService } from './integration-clients.service';

const DAY = 86_400_000;
const TABS = ['settings', 'keys', 'rights', 'requests'] as const;

/** One system that works with this one: how it signs in, what it may do and what it did. */
@Component({
  selector: 'xrm-integration-client',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ClientKeysComponent, ClientRequestsComponent, ClientRightsComponent, ClientSettingsComponent, MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="client()?.name ?? ('integrationClients.one' | translate)" [lead]="client()?.purpose" [crumb]="'integrationClients.title' | translate" crumbLink="/xrm/admin/s2s/clients">
        @if (client(); as now) {
          <ng-container titleNote>
            <base-status [tone]="tones[now.status]" [label]="'integrationClients.states.' + now.status | translate" />
            @if (now.environment) { <span class="chip">{{ 'integrationClients.environments.' + now.environment | translate }}</span> }
          </ng-container>
        }
        @if (client(); as now) {
          @if (now.status === 'active') { <button type="button" class="btn" data-suspend [disabled]="work.busy()" (click)="suspend()">{{ 'integrationClients.suspend' | translate }}</button> }
          @else { <button type="button" class="btn btn-primary" data-activate [disabled]="work.busy()" (click)="switchTo('active')">{{ 'integrationClients.activate' | translate }}</button> }
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate">
            @if (now.service_user_ref) { <a role="menuitem" [routerLink]="'/xrm/entity/' + person + '/form'" [queryParams]="{ id: now.service_user_ref }">{{ 'integrationClients.account' | translate }}</a><hr role="separator" /> }
            <button type="button" role="menuitem" class="danger" data-delete (click)="drop()">{{ 'integrationClients.delete' | translate }}</button>
          </base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (found.value(); as all) {
        @switch (missing()) {
          @case ('ended') { <p class="notice" data-tone="warning" data-missing><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'integrationClients.ended' | translate: { day: format.day(format.lastDay(all.client.expires_at)) } }}</p> }
          @case ('idle') { <p class="notice" data-tone="warning" data-missing><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'integrationClients.idle' | translate: { day: format.day(all.client.last_used_at) } }}</p> }
          @case ('key') { <p class="notice" data-tone="warning" data-missing><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'integrationClients.noKey' | translate }}@if (shown() !== 'keys') { <button type="button" class="btn-link" (click)="show('keys')">{{ 'integrationClients.toKeys' | translate }}</button> }</p> }
          @case ('role') { <p class="notice" data-tone="warning" data-missing><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'integrationClients.noRole' | translate }}@if (shown() !== 'rights') { <button type="button" class="btn-link" (click)="show('rights')">{{ 'integrationClients.toRights' | translate }}</button> }</p> }
        }
        <div role="tablist" [attr.aria-label]="all.client.name">
          @for (one of tabs; track one) {
            <button type="button" role="tab" [id]="'client-tab-' + one" aria-controls="client-panel" [attr.data-tab]="one" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'integrationClients.tab.' + one | translate }}</button>
          }
        </div>
        <div id="client-panel" role="tabpanel" [attr.aria-labelledby]="'client-tab-' + shown()">
          @switch (shown()) {
            @case ('settings') { <xrm-client-settings [client]="all.client" (saved)="reload()" /> }
            @case ('keys') { <xrm-client-keys [client]="all.client" [providers]="all.providers" (changed)="reload()" /> }
            @case ('rights') { <xrm-client-rights [client]="all.client" [roles]="all.roles" (changed)="reload()" /> }
            @case ('requests') { <xrm-client-requests [client]="all.client.id" /> }
          }
        </div>
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class IntegrationClientComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input.required<string>();
  readonly tab = input<string>();

  protected readonly person = PERSON;
  protected readonly tones = STATE_TONES;
  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'settings');
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.read(id).pipe(switchMap(client => forkJoin({
    client: of(client), providers: this.service.providers(id),
    // What its account may do is a help here; without it the page still works.
    roles: client.service_user_ref ? this.service.roles(client.service_user_ref).pipe(catchError(() => of(null))) : of([]),
  }))));
  protected readonly client = computed(() => { const client = this.found.value()?.client; return client?.id === this.id() ? client : undefined; });
  protected readonly work = pageWork(() => this.reload());

  /** The first thing that keeps it from working. */
  protected readonly missing = computed(() => {
    const all = this.found.value();
    if (!all) return null;
    const { client, providers, roles } = all;
    if (client.expires_at && new Date(client.expires_at) <= new Date()) return 'ended';
    if (client.last_used_at && Date.now() - Date.parse(client.last_used_at) >= client.auto_disable_days * DAY) return 'idle';
    if (!client.keys.some(key => key.status === 'active') && !client.oauth_public_key_set && !providers.length) return 'key';
    return roles && !roles.length ? 'role' : null;
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(tab: string): void {
    this.work.clear();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === TABS[0] ? null : tab }, queryParamsHandling: 'merge' });
  }

  protected async suspend(): Promise<void> {
    const name = this.client()?.name ?? '';
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('integrationClients.suspendTitle', { name }), message: this.lang.translate('integrationClients.suspendAsk'),
      confirmText: this.lang.translate('integrationClients.suspend'), cancelText: this.lang.translate('work.keep'), variant: 'warning',
    });
    if (sure) await this.switchTo('suspended');
  }

  protected async switchTo(status: 'active' | 'suspended'): Promise<void> {
    const client = this.client();
    if (client) await this.work.run(this.service.change(client, { status }), this.lang.translate(`integrationClients.${status === 'active' ? 'activated' : 'suspendedNow'}`));
  }

  protected async drop(): Promise<void> {
    const client = this.client();
    if (!client) return;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('integrationClients.deleteTitle', { name: client.name }), message: this.lang.translate('integrationClients.deleteAsk'),
      confirmText: this.lang.translate('integrationClients.delete'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure && await this.work.run(this.service.remove(client.id))) void this.router.navigateByUrl('/xrm/admin/s2s/clients');
  }
}
