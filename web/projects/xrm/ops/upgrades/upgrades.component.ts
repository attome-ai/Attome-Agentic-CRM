import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { catchError, map, of } from 'rxjs';

import { type Upgrade, UpgradeDetailComponent } from './upgrade-detail.component';

/** The part of `GET /api/v1/admin/license/modules` this page reads. */
interface ModuleConfiguration { modules: { name: string; enabled: boolean }[] }

const PAGE_SIZE = 20;
const TONES: Record<Upgrade['status'], Tone> = { started: 'info', verified: 'good', failed: 'danger', rolled_back: 'warning' };

/**
 * AB8-T8: every upgrade of this deployment, newest first; one opens with its
 * checks, its rehearsal and what it changed for the modules in use here.
 */
@Component({
  selector: 'attome-ops-upgrades',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, PageHeaderComponent, TranslatePipe, UpgradeDetailComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'ops.upgrades.title' | translate" [lead]="'ops.upgrades.lead' | translate" />
      <base-data-table testId="up-history" [columns]="columns()" [rows]="upgrades.value()?.items" [error]="upgrades.error()"
                       [total]="upgrades.value()?.total ?? 0" [at]="page()" [pageSize]="pageSize" (turned)="page.set($event)"
                       [label]="'ops.upgrades.title' | translate" [emptyHeading]="'ops.upgrades.none' | translate" [emptyText]="'ops.upgrades.noneText' | translate" (retry)="turn.set(turn() + 1)">
        <ng-template [baseCell]="upgrades.value()?.items" column="versions" let-one>
          <button type="button" class="btn-link" [attr.data-upgrade]="one.id" (click)="open.set(one)">{{ versions(one) }}</button>
        </ng-template>
      </base-data-table>
      <base-modal side wide testId="up-detail" [open]="open() !== null" [heading]="heading()" (closed)="open.set(null)">
        @if (open(); as one) { <attome-ops-upgrade-detail [upgrade]="one" [enabledModules]="modules.value() ?? none" /> }
        <button type="button" modalActions class="btn" (click)="open.set(null)">{{ 'ui.close' | translate }}</button>
      </base-modal>
    </section>
  `,
})
export class UpgradesComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly none: ReadonlySet<string> = new Set();
  protected readonly turn = signal(0);
  protected readonly page = signal(1);
  protected readonly upgrades = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) =>
    this.sdk.get<{ items: Upgrade[]; total: number }>('/api/v1/ops/upgrades', { query: { page: String(page), page_size: String(PAGE_SIZE) } }));
  // Who may not read the modules sees only what an upgrade changed for everybody.
  protected readonly modules = answerTo(() => true, () => this.sdk.get<ModuleConfiguration>('/api/v1/admin/license/modules').pipe(
    map(answer => new Set(answer.modules.filter(module => module.enabled).map(module => module.name))),
    catchError(() => of(new Set<string>())),
  ));
  protected readonly open = signal<Upgrade | null>(null);
  protected readonly heading = computed(() => {
    const one = this.open();
    return one ? this.versions(one) : '';
  });

  protected readonly columns = computed<DataColumn<Upgrade>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.upgrades.${key}`);
    return [
      { key: 'versions', label: say('versions'), sortable: false },
      { key: 'status', label: say('result'), kind: 'status', value: one => say(`status.${one.status}`), tone: one => TONES[one.status] },
      { key: 'started_at', label: say('started'), kind: 'moment' },
      { key: 'started_by', label: say('by'), value: one => one.started_by && this.names.record(PERSON, one.started_by) },
    ];
  });

  /** "2.3.0 to 2.4.0"; the first version has none before it. */
  protected versions(one: Upgrade): string {
    return one.from_version
      ? this.lang.translate('ops.upgrades.fromTo', { from: one.from_version, to: one.to_version ?? '?' })
      : one.to_version ?? '?';
  }
}
