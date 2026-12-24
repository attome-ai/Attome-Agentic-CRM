import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, CopyComponent, type DataColumn, DataTableComponent, OutcomeComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { type OidcDomainItem, SecurityAdminService } from '../security-admin.service';

/** The email domains whose people are sent to a provider; each must be proved to belong to the company. */
@Component({
  selector: 'xrm-provider-domains',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, CopyComponent, DataTableComponent, OutcomeComponent, RowActionsDirective, TranslatePipe],
  template: `
    <p class="muted">{{ 'oidcAdmin.domainsIntro' | translate }}</p>
    <base-outcome [work]="work" />
    @if (!readonly()) {
      <form class="card field-stack" (submit)="$event.preventDefault(); add(domain, only)">
        <div class="form-row-2">
          <label class="field"><span>{{ 'oidcAdmin.domain' | translate }}</span><input #domain required dir="ltr" autocomplete="off" data-domain [placeholder]="'oidcAdmin.domainPlaceholder' | translate" /></label>
          <div class="btn-row"><button type="submit" class="btn" data-testid="oidc-add-domain" [disabled]="work.busy()">{{ 'oidcAdmin.addDomain' | translate }}</button></div>
        </div>
        <label class="checkbox-row"><input #only type="checkbox" data-only />{{ 'oidcAdmin.ssoOnly' | translate }}</label>
      </form>
    }
    <base-data-table testId="provider-domains" sort="domain" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'oidcAdmin.tab.domains' | translate" [emptyHeading]="'oidcAdmin.noDomains' | translate">
      <ng-template [baseCell]="found.value()" column="proof" let-row>
        @if (row.verified_at) { — } @else {
          <dl class="facts proof"><dt>{{ 'oidcAdmin.record' | translate }}</dt><dd dir="ltr"><code>{{ row.verification_record_name }}</code><base-copy [text]="row.verification_record_name" /></dd>
            <dt>{{ 'oidcAdmin.recordValue' | translate }}</dt><dd dir="ltr"><code>{{ row.verification_record_value }}</code><base-copy [text]="row.verification_record_value" /></dd></dl>
          <p class="hint">{{ (row.last_error ? 'oidcAdmin.notFoundYet' : 'oidcAdmin.publishTxt') | translate }}</p>
        }
      </ng-template>
      <ng-template [baseRowActions]="readonly() ? null : found.value()" let-row>
        @if (!row.verified_at) { <button type="button" class="btn btn-sm" data-testid="oidc-verify" [disabled]="work.busy()" (click)="verify(row)">{{ 'oidcAdmin.verify' | translate }}</button> }
        <button type="button" class="btn-text" [attr.data-remove]="row.domain" [disabled]="work.busy()" (click)="drop(row)">{{ 'oidcAdmin.remove' | translate }}</button>
      </ng-template>
    </base-data-table>
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    .form-row-2 { align-items: end; }
    .proof { margin: 0; }
    .proof code { overflow-wrap: anywhere; }
  `,
})
export class ProviderDomainsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  readonly provider = input.required<string>();
  readonly readonly = input(false);

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ provider: this.provider(), turn: this.turn() }),
    ({ provider }) => this.service.listOidcDomains().pipe(map(domains => domains.filter(domain => domain.provider_id === provider))));
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<OidcDomainItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`oidcAdmin.${key}`);
    return [
      { key: 'domain', label: say('domain'), note: domain => (domain.sso_only ? say('ssoOnly') : null) },
      { key: 'verified_at', label: say('state'), kind: 'status', value: domain => say(domain.verified_at ? 'verified' : 'notVerified'), tone: domain => (domain.verified_at ? 'good' : 'warning') },
      { key: 'proof', label: say('proof'), sortable: false },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async add(domain: HTMLInputElement, only: HTMLInputElement): Promise<void> {
    const name = domain.value.trim();
    if (!name || !await this.work.run(this.service.createOidcDomain({ provider_id: this.provider(), domain: name, sso_only: only.checked }), this.lang.translate('oidcAdmin.domainAdded', { domain: name }))) return;
    domain.value = '';
    only.checked = false;
  }

  protected async verify(domain: OidcDomainItem): Promise<void> {
    const done = await this.work.run(this.service.verifyOidcDomain(domain.id));
    if (!done) return;
    const found = !!done.answer.verified_at;
    (found ? this.work.done : this.work.failed).set(this.lang.translate(found ? 'oidcAdmin.nowVerified' : 'oidcAdmin.stillMissing', { domain: domain.domain }));
  }

  protected async drop({ id, domain }: OidcDomainItem): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('oidcAdmin.removeDomainTitle', { domain }), message: this.lang.translate('oidcAdmin.removeDomainAsk'),
      confirmText: this.lang.translate('oidcAdmin.remove'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.deleteOidcDomain(id), this.lang.translate('oidcAdmin.domainRemoved', { domain }));
  }
}
