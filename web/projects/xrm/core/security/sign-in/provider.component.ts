import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type OidcProviderItem, SecurityAdminService } from '../security-admin.service';
import { ProviderDomainsComponent } from './provider-domains.component';
import { ProviderGroupsComponent } from './provider-groups.component';
import { ProviderHealthComponent } from './provider-health.component';
import { ProviderSettingsComponent } from './provider-settings.component';

const TABS = ['settings', 'domains', 'groups', 'health'] as const;
const LIST = '/xrm/admin/security/oidc-providers';

/** One sign-in provider, or a new one at `/new`. */
@Component({
  selector: 'xrm-oidc-provider-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, ProviderDomainsComponent, ProviderGroupsComponent, ProviderHealthComponent, ProviderSettingsComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="heading()" [lead]="(creating() ? 'oidcAdmin.newLead' : '') | translate" [crumb]="'oidcAdmin.title' | translate" [crumbLink]="list">
        @if (provider(); as now) {
          @if (now.read_only) { <span titleNote class="chip">{{ 'oidcAdmin.fromFile' | translate }}</span> }
          @else if (!now.enabled) { <span titleNote class="chip" data-tone="neutral">{{ 'oidcAdmin.off' | translate }}</span> }
        }
        @if (provider() && !provider()!.read_only) {
          <button type="button" class="btn" data-testid="oidc-test" [disabled]="work.busy()" (click)="test()">{{ 'oidcAdmin.test' | translate }}</button>
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate"><button type="button" role="menuitem" class="danger" data-delete (click)="drop()">{{ 'oidcAdmin.delete' | translate }}</button></base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (creating()) { <xrm-provider-settings (saved)="open($event)" /> }
      @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (provider(); as now) {
        @if (now.read_only) { <p class="notice" data-tone="info" data-read-only><i class="las la-info-circle" aria-hidden="true"></i>{{ 'oidcAdmin.fromFileHint' | translate }}</p> }
        <div role="tablist" [attr.aria-label]="heading()">
          @for (one of tabs; track one) {
            <button type="button" role="tab" [id]="'provider-tab-' + one" aria-controls="provider-panel" [attr.data-tab]="one" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'oidcAdmin.tab.' + one | translate }}</button>
          }
        </div>
        <div id="provider-panel" role="tabpanel" [attr.aria-labelledby]="'provider-tab-' + shown()">
          @switch (shown()) {
            @case ('settings') { <xrm-provider-settings [provider]="now" [readonly]="now.read_only" (saved)="reload()" /> }
            @case ('domains') { <xrm-provider-domains [provider]="now.id!" [readonly]="now.read_only" /> }
            @case ('groups') { <xrm-provider-groups [provider]="now.id!" [readonly]="now.read_only" /> }
            @case ('health') { <xrm-provider-health [provider]="now.id!" /> }
          }
        </div>
      } @else if (found.value()) { <base-message kind="empty" [heading]="'oidcAdmin.notFound' | translate" /> }
      @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class OidcProviderFormComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input.required<string>();
  readonly tab = input<string>();

  protected readonly list = LIST;
  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'settings');
  protected readonly creating = computed(() => this.id() === 'new');
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => (this.creating() ? null : { id: this.id(), turn: this.turn() }), () => this.service.listOidcProviders());
  protected readonly provider = computed(() => (this.creating() ? undefined : this.found.value()?.find(one => one.id === this.id())));
  protected readonly heading = computed(() => {
    const now = this.provider();
    if (!now) return this.lang.translate(this.creating() ? 'oidcAdmin.newTitle' : 'oidcAdmin.one');
    return this.lang.current() === 'ar' ? now.display_name_ar || now.display_name : now.display_name;
  });
  protected readonly work = pageWork();

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(tab: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === TABS[0] ? null : tab }, queryParamsHandling: 'merge' });
  }
  protected open(provider: OidcProviderItem): void { void this.router.navigate([LIST, provider.id], { replaceUrl: true }); }

  /** Opens the provider's sign-in in a new tab; how it went is shown there. */
  protected async test(): Promise<void> {
    const start = await this.work.run(this.service.testOidcProvider(this.id()), this.lang.translate('oidcAdmin.testOpened'));
    if (start) window.open(start.answer.authorize_url, '_blank', 'noopener');
  }

  protected async drop(): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('oidcAdmin.deleteTitle', { name: this.heading() }), message: this.lang.translate('oidcAdmin.deleteAsk'),
      confirmText: this.lang.translate('oidcAdmin.delete'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure && await this.work.run(this.service.deleteOidcProvider(this.id()))) void this.router.navigateByUrl(LIST);
  }
}
