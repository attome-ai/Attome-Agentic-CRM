import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, stateText } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type SecretInventoryRow, SecretsAdminService } from '../data/services/secrets-admin.service';

/**
 * Z1-T14: every secret this server's settings hold, what uses it, the key in
 * use and its age, and which one is older than `security.secret_max_age_days`.
 * The server sends no value, and this page has no place for one.
 */
@Component({
  selector: 'xrm-secrets-inventory',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'secretsAdmin.title' | translate" [lead]="'secretsAdmin.intro' | translate" />
      <base-data-table rowKey="name" testId="secrets" sort="name" [columns]="columns()" [rows]="secrets.value()?.items" [error]="secrets.error()"
                       [label]="'secretsAdmin.title' | translate" [emptyHeading]="'secretsAdmin.empty' | translate" (retry)="turn.set(turn() + 1)" />
    </section>
  `,
})
export class SecretsInventoryComponent {
  private readonly svc = inject(SecretsAdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly turn = signal(0);
  protected readonly secrets = answerTo(() => this.turn() + 1, () => this.svc.secrets());

  protected readonly columns = computed<DataColumn<SecretInventoryRow>[]>(() => {
    const say = (key: string, args?: Record<string, string | number>): string => this.lang.translate(`secretsAdmin.${key}`, args);
    const state = (row: SecretInventoryRow): 'unset' | 'overAge' | 'fine' => (!row.set ? 'unset' : row.over_age ? 'overAge' : 'fine');
    return [
      { key: 'name', label: say('name'), kind: 'code' },
      { key: 'used_by', label: say('usedBy'), value: row => this.format.list(row.used_by.map(use => stateText(this.lang, use))) },
      { key: 'state', label: say('state'), kind: 'status', choose: say('allStates'), value: row => say(`states.${state(row)}`), tone: row => ({ unset: 'neutral', overAge: 'warning', fine: 'good' } as const)[state(row)] },
      { key: 'age_days', label: say('age'), kind: 'number', written: ({ age_days }) => say('days', { count: age_days ?? 0, n: this.format.number(age_days ?? 0) }) },
      { key: 'active_key_id', label: say('activeKey'), kind: 'code', wideOnly: true },
    ];
  });
}
