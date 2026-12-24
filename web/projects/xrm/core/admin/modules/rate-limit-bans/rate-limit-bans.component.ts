import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

/** `attome_server::middleware::rate_limit::ActiveBan`. */
export interface ActiveBan {
  /** `user:{id}` or `ip:{address}`. */
  bucket: string;
  category: string | null;
  seconds_left: number;
}

/** Q20-T5: who is refused for a while after running into a limit again and again, and a way to let them in at once. */
@Component({
  selector: 'xrm-rate-limit-bans',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'rateLimitBans.title' | translate" [lead]="'rateLimitBans.lead' | translate" />
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table rowKey="bucket" testId="blocked-callers" [columns]="columns()" [rows]="bans.value()?.items" [error]="bans.error()"
                       [label]="'rateLimitBans.title' | translate" [emptyHeading]="'rateLimitBans.none' | translate" [emptyText]="'rateLimitBans.noneText' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="bans.value()?.items" let-ban>
          <button type="button" class="btn btn-sm" [attr.data-lift]="ban.bucket" [disabled]="busy()" (click)="lift(ban)">{{ 'rateLimitBans.lift' | translate }}</button>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class RateLimitBansComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);

  private readonly turn = signal(0);
  protected readonly bans = answerTo(() => this.turn() + 1, () => this.sdk.get<{ items: ActiveBan[] }>('/api/v1/admin/rate-limits/bans'));
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<ActiveBan>[]>(() => {
    const say = (key: string) => this.lang.translate(`rateLimitBans.${key}`);
    return [
      { key: 'who', label: say('who'), value: ban => this.who(ban), note: ban => say(ban.bucket.startsWith('user:') ? 'person' : 'address') },
      { key: 'category', label: say('limit'), value: ban => ban.category && this.lang.translate(`limitsPage.name.rate_limit.${ban.category}`) },
      { key: 'seconds_left', label: say('left'), kind: 'number', written: ban => this.format.duration(Math.max(60, ban.seconds_left) * 1000) },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected lift(ban: ActiveBan): void {
    this.busy.set(true);
    this.failed.set(null);
    this.sdk.delete(`/api/v1/admin/rate-limits/bans/${encodeURIComponent(ban.bucket)}`).subscribe({
      next: () => {
        this.busy.set(false);
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private who({ bucket }: ActiveBan): string {
    const id = bucket.slice(bucket.indexOf(':') + 1);
    return bucket.startsWith('user:') ? this.names.record(PERSON, id) || this.lang.translate('rateLimitBans.unnamed') : id;
  }
}
