import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type ConfigChange, type ConfigStartRow, SecretsAdminService } from '../data/services/secrets-admin.service';

/** How many starts one page holds. */
const PAGE = 25;

/**
 * Z1-T14: every start of a server with the version and the settings it ran
 * with, newest first. Two of them chosen show the settings that differ; of a
 * secret only whether it was set, for its value is never kept.
 */
@Component({
  selector: 'xrm-config-starts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'configStarts.title' | translate" [lead]="'configStarts.intro' | translate">
        <button type="button" class="btn-primary" data-testid="compare-starts" [disabled]="picked().length !== 2" (click)="compare()">{{ 'configStarts.compare' | translate }}</button>
      </base-page-header>

      <base-data-table testId="starts" [columns]="columns()" [rows]="starts.value()?.items" [total]="starts.value()?.total ?? 0" [at]="page()" [pageSize]="size"
                       [error]="starts.error()" [label]="'configStarts.title' | translate" [emptyHeading]="'configStarts.empty' | translate"
                       (turned)="page.set($event)" (retry)="turn.set(turn() + 1)">
        <ng-template [baseCell]="starts.value()?.items" column="pick" let-row>
          <input type="checkbox" [attr.data-pick]="row.id" [attr.aria-label]="'configStarts.pick' | translate: { when: format.moment(row.started_at) }"
                 [checked]="isPicked(row.id)" [disabled]="picked().length > 1 && !isPicked(row.id)" (change)="toggle(row)" />
        </ng-template>
      </base-data-table>

      @if (compared()) {
        <h2>{{ 'configStarts.changes' | translate }}</h2>
        <base-data-table rowKey="path" testId="changed-settings" sort="path" [columns]="differences()" [rows]="changes.value()?.items" [error]="changes.error()"
                         [label]="'configStarts.changes' | translate" [emptyHeading]="'configStarts.noChanges' | translate" (retry)="compare()" />
      }
    </section>
  `,
})
export class ConfigStartsComponent {
  private readonly svc = inject(SecretsAdminService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  protected readonly size = PAGE;
  protected readonly page = signal(1);
  protected readonly turn = signal(0);
  protected readonly starts = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) => this.svc.starts(page, PAGE));
  /** The starts to compare, also from different pages. */
  protected readonly picked = signal<readonly ConfigStartRow[]>([]);
  /** The two that are compared, the earlier one first. */
  protected readonly compared = signal<readonly [string, string] | null>(null);
  protected readonly changes = answerTo(() => this.compared(), ([a, b]) => this.svc.diff(a, b));

  protected readonly columns = computed<DataColumn<ConfigStartRow>[]>(() => {
    const say = (key: string): string => this.lang.translate(`configStarts.${key}`);
    return [
      { key: 'pick', label: say('choose') },
      { key: 'started_at', label: say('startedAt'), kind: 'moment' },
      { key: 'node_name', label: say('node'), kind: 'code' },
      { key: 'app_version', label: say('version'), kind: 'code' },
      // Two starts with the same mark ran with the same settings.
      { key: 'fingerprint', label: say('fingerprint'), kind: 'code', value: row => row.fingerprint.slice(0, 12), wideOnly: true },
    ];
  });
  protected readonly differences = computed<DataColumn<ConfigChange>[]>(() => {
    const say = (key: string): string => this.lang.translate(`configStarts.${key}`);
    const written = (value: unknown): string => (value === null || value === undefined ? say('notSet') : typeof value === 'string' ? value : JSON.stringify(value));
    return [
      { key: 'path', label: say('key'), kind: 'code' },
      { key: 'before', label: say('before'), value: row => written(row.before) },
      { key: 'after', label: say('after'), value: row => written(row.after) },
    ];
  });

  protected isPicked(id: string): boolean { return this.picked().some(start => start.id === id); }

  protected toggle(start: ConfigStartRow): void {
    this.picked.update(all => (all.some(({ id }) => id === start.id) ? all.filter(({ id }) => id !== start.id) : [...all, start].slice(-2)));
    this.compared.set(null);
  }

  protected compare(): void {
    const [a, b] = [...this.picked()].sort((x, y) => x.started_at.localeCompare(y.started_at));
    if (b) this.compared.set([a.id, b.id]);
  }
}
