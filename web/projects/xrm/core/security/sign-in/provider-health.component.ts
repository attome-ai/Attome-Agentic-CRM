import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { SecurityAdminService } from '../security-admin.service';

interface Failure { kind: string; count: number }
/** What can go wrong between Attome and a provider, as the server names it. */
export const FAILURE_KINDS = ['discovery', 'jwks', 'token_exchange', 'id_token_rejected', 'clock_skew'] as const;

/** Sign-ins through a provider that failed since the server was started, and what to do about them. */
@Component({
  selector: 'xrm-provider-health',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, TranslatePipe],
  template: `
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else if (found.value(); as now) {
      <p class="muted">{{ (now.last_failure_at ? 'oidcAdmin.lastFailure' : 'oidcAdmin.sinceStart') | translate: { when: format.moment(now.last_failure_at) } }}</p>
      <base-data-table testId="provider-failures" rowKey="kind" [columns]="columns()" [rows]="failures()" [label]="'oidcAdmin.tab.health' | translate" [emptyHeading]="'oidcAdmin.noFailures' | translate" />
    } @else { <base-message kind="loading" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ProviderHealthComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly provider = input.required<string>();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ provider: this.provider(), turn: this.turn() }), ({ provider }) => this.service.oidcProviderHealth(provider));
  protected readonly failures = computed<Failure[]>(() => Object.entries((this.found.value()?.failures ?? {}) as Record<string, number>)
    .map(([kind, count]) => ({ kind, count: Number(count) })).filter(one => one.count > 0).sort((a, b) => b.count - a.count));
  protected readonly columns = computed<DataColumn<Failure>[]>(() => {
    const known = (kind: string) => (FAILURE_KINDS as readonly string[]).includes(kind);
    return [
      { key: 'kind', label: this.lang.translate('oidcAdmin.problem'), value: one => this.lang.translate(known(one.kind) ? `oidcAdmin.failure.${one.kind}` : 'oidcAdmin.failure.other'), note: one => (known(one.kind) ? this.lang.translate(`oidcAdmin.remedy.${one.kind}`) : one.kind) },
      { key: 'count', label: this.lang.translate('oidcAdmin.times'), kind: 'number' },
    ];
  });
}
