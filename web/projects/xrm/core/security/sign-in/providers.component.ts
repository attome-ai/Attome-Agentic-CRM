import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type OidcProviderItem, SecurityAdminService } from '../security-admin.service';

/** The services people can sign in with, like the company's Microsoft or Google accounts. */
@Component({
  selector: 'xrm-oidc-providers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'oidcAdmin.title' | translate" [lead]="'oidcAdmin.lead' | translate">
        @if (found.value()?.length) { <a class="btn btn-primary" routerLink="new" data-testid="oidc-new">{{ 'oidcAdmin.add' | translate }}</a> }
      </base-page-header>
      <base-data-table testId="sign-in-providers" rowKey="key" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'oidcAdmin.title' | translate"
                       [emptyHeading]="'oidcAdmin.none' | translate" [emptyText]="'oidcAdmin.noneText' | translate">
        <a emptyAction class="btn btn-primary" routerLink="new" data-testid="oidc-new">{{ 'oidcAdmin.add' | translate }}</a>
        <ng-template [baseCell]="found.value()" column="name" let-row>
          <span class="cell-body">@if (row.id) { <a class="cell-link" [routerLink]="row.id">{{ nameOf(row) }}</a> } @else { <span>{{ nameOf(row) }}</span> }
            @if (row.read_only) {&ngsp;<span class="chip" data-config [title]="'oidcAdmin.fromFileHint' | translate">{{ 'oidcAdmin.fromFile' | translate }}</span> }</span>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class OidcProvidersComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.listOidcProviders());
  protected readonly columns = computed<DataColumn<OidcProviderItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`oidcAdmin.${key}`);
    return [
      { key: 'name', label: say('displayName'), value: provider => this.nameOf(provider) },
      { key: 'issuer', label: say('issuer'), kind: 'code' },
      { key: 'enabled', label: say('state'), kind: 'status', value: provider => say(provider.enabled ? 'on' : 'off'), tone: provider => (provider.enabled ? 'good' : 'neutral') },
    ];
  });

  protected nameOf(provider: OidcProviderItem): string {
    return this.lang.current() === 'ar' && provider.display_name_ar ? provider.display_name_ar : provider.display_name;
  }
}
