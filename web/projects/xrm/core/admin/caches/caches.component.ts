import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { CacheAdminService, type CacheStatsRow } from '../data/services/cache-admin.service';

/**
 * Z3-T10: what the server that answers keeps at hand, how often it could use
 * it, and a way to empty one of them, or one entry of it. Emptying is written
 * to the audit log and reaches every server (Z3-T9). No kept value is shown,
 * and the server sends none.
 */
@Component({
  selector: 'xrm-caches',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'cachesAdmin.title' | translate" [lead]="'cachesAdmin.intro' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table rowKey="name" testId="caches" sort="name" [columns]="columns()" [rows]="caches.value()?.items" [error]="caches.error()"
                       [label]="'cachesAdmin.title' | translate" [emptyHeading]="'cachesAdmin.empty' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="caches.value()?.items" let-row>
          <button type="button" class="btn btn-sm" [attr.data-empty]="row.name" (click)="ask(row.name)">{{ 'cachesAdmin.purge' | translate }}</button>
        </ng-template>
      </base-data-table>
      @if (caches.value()?.items?.[0]?.node; as node) { <p class="muted">{{ 'cachesAdmin.node' | translate: { node } }}</p> }

      <base-modal testId="empty-cache" [open]="asked() !== null" [heading]="'cachesAdmin.confirmTitle' | translate: { name: asked() ?? '' }" (closed)="asked.set(null)">
        <p>{{ 'cachesAdmin.confirmBody' | translate }}</p>
        <label class="field"><span>{{ 'cachesAdmin.key' | translate }}</span>
          <input type="text" class="mono-input" maxlength="512" autocomplete="off" data-testid="cache-key" [value]="key()" (input)="key.set($any($event.target).value)" />
          <span class="hint">{{ 'cachesAdmin.keyHint' | translate }}</span></label>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="asked.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="button" class="btn btn-danger-fill" data-testid="empty-cache-go" [disabled]="busy()" (click)="empty()">{{ (key().trim() ? 'cachesAdmin.purgeKey' : 'cachesAdmin.purgeAll') | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class CachesComponent {
  private readonly svc = inject(CacheAdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly caches = answerTo(() => this.turn() + 1, () => this.svc.list());
  protected readonly done = signal<string | null>(null);
  /** The one somebody is about to empty. */
  protected readonly asked = signal<string | null>(null);
  protected readonly key = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<CacheStatsRow>[]>(() => {
    const say = (key: string): string => this.lang.translate(`cachesAdmin.${key}`);
    return [
      { key: 'name', label: say('name'), kind: 'code' },
      { key: 'entries', label: say('entries'), kind: 'number' },
      { key: 'rate', label: say('hitRate'), kind: 'number', value: ({ hits, misses }) => (hits + misses ? hits / (hits + misses) : null), written: ({ hits, misses }) => this.format.percent(hits / (hits + misses)) },
      { key: 'evictions', label: say('evictions'), kind: 'number' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected ask(name: string): void {
    this.done.set(null);
    this.failed.set(null);
    this.key.set('');
    this.asked.set(name);
  }

  protected empty(): void {
    const name = this.asked();
    if (!name || this.busy()) return;
    const key = this.key().trim() || null;
    this.busy.set(true);
    this.svc.purge(name, key).subscribe({
      next: () => {
        this.busy.set(false);
        this.asked.set(null);
        this.done.set(this.lang.translate(key ? 'cachesAdmin.purgedKey' : 'cachesAdmin.purgedAll', { name }));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
