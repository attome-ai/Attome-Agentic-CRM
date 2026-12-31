import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { type ApiKeyUsageRow, ApiUsageService, type ApiUsageSummaryRow, MAX_KEY_QUOTA, USAGE_WINDOWS } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';

/** How many keys one page holds. */
const PAGE = 50;

/** What somebody wrote as a limit: a whole number in range, nothing (no limit), or neither. Pure. */
export function parseQuota(text: string): { ok: true; value: number | null } | { ok: false } {
  const written = text.trim();
  if (!written) return { ok: true, value: null };
  const value = /^\d+$/.test(written) ? Number(written) : 0;
  return value >= 1 && value <= MAX_KEY_QUOTA ? { ok: true, value } : { ok: false };
}

/**
 * S10-T1, `/xrm/admin/api-usage`: every API key with its owner, how much it
 * asked in the period and its own limit per minute, which the server holds
 * it to on every address; and what was asked most. Requests are counted each
 * night, so today's show tomorrow. For administrators of the system, as the
 * API is.
 */
@Component({
  selector: 'xrm-api-usage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'apiUsage.title' | translate" [lead]="'apiUsage.subtitle' | translate">
        <label class="inline-field"><span>{{ 'apiUsage.window' | translate }}</span>
          <select data-testid="usage-window" (change)="look($any($event.target).value)">
            @for (count of windows; track count) { <option [value]="count" [selected]="count === days()">{{ 'apiUsage.days' | translate: { count, n: format.number(count) } }}</option> }
          </select>
        </label>
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }

      <h2>{{ 'apiUsage.keys' | translate }}</h2>
      <base-data-table testId="api-keys" [columns]="keyColumns()" [rows]="keys()" [total]="answer.value()?.total ?? 0" [at]="page()" [pageSize]="size" [error]="answer.error()"
                       [label]="'apiUsage.keys' | translate" [emptyHeading]="'apiUsage.noKeys' | translate" (turned)="page.set($event)" (retry)="again()">
        <ng-template [baseRowActions]="keys()" let-row>
          @if (row.is_active) { <button type="button" class="btn btn-sm" [attr.data-limit]="row.id" (click)="ask(row)">{{ 'apiUsage.change' | translate }}</button> }
        </ng-template>
      </base-data-table>

      <h2>{{ 'apiUsage.routes' | translate }}</h2>
      <base-data-table rowKey="route_template" testId="api-routes" [columns]="routeColumns()" [rows]="routes.value()?.items" [error]="routes.error()"
                       [label]="'apiUsage.routes' | translate" [emptyHeading]="'apiUsage.noRoutes' | translate" (retry)="again()" />

      <base-modal testId="key-limit" [open]="asked() !== null" [heading]="'apiUsage.quotaFor' | translate: { name: asked()?.name ?? '' }" (closed)="asked.set(null)">
        <form id="key-limit-form" (submit)="$event.preventDefault(); save()">
          <label class="field"><span>{{ 'apiUsage.quota' | translate }}</span>
            <input type="text" inputmode="numeric" autocomplete="off" data-testid="key-limit-value" [placeholder]="'apiUsage.noQuota' | translate" [value]="draft()" (input)="draft.set($any($event.target).value)" />
            <span class="hint">{{ 'apiUsage.quotaHint' | translate }}</span></label>
        </form>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="asked.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="key-limit-form" class="btn-primary" data-testid="key-limit-save" [disabled]="busy()">{{ 'apiUsage.save' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class ApiUsageComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ApiUsageService);
  protected readonly format = inject(LocalFormat);

  protected readonly windows = USAGE_WINDOWS;
  protected readonly size = PAGE;
  protected readonly days = signal(7);
  protected readonly page = signal(1);
  private readonly turn = signal(0);
  protected readonly answer = answerTo(() => ({ days: this.days(), page: this.page(), turn: this.turn() }), ({ days, page }) => this.svc.keys(days, page, PAGE));
  protected readonly routes = answerTo(() => ({ days: this.days(), turn: this.turn() }), ({ days }) => this.svc.summary(days));
  protected readonly keys = computed(() => this.answer.value()?.items);
  private readonly names = computed(() => new Map(this.keys()?.map(({ id, name }) => [id, name])));

  protected readonly done = signal<string | null>(null);
  /** The key whose limit is being changed. */
  protected readonly asked = signal<ApiKeyUsageRow | null>(null);
  protected readonly draft = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly keyColumns = computed<DataColumn<ApiKeyUsageRow>[]>(() => [
    { key: 'name', label: this.say('key'), codeName: row => row.public_key },
    { key: 'owner', label: this.say('owner'), value: row => row.owner_name || this.say('ownerGone') },
    { key: 'total_requests', label: this.say('requests'), kind: 'number' },
    { key: 'last_used_at', label: this.say('lastUsed'), kind: 'ago' },
    { key: 'limit', label: this.say('quota'), value: row => (row.requests_per_minute ? this.say('aMinute', { n: this.format.number(row.requests_per_minute) }) : this.say('noQuota')) },
    { key: 'state', label: this.say('state'), kind: 'status', value: row => (row.is_active ? 'active' : 'revoked') },
  ]);
  protected readonly routeColumns = computed<DataColumn<ApiUsageSummaryRow>[]>(() => [
    { key: 'route', label: this.say('route'), kind: 'code', value: row => `${row.method} ${row.route_template}` },
    // A key that is on another page of the list above has no name here.
    { key: 'caller', label: this.say('caller'), value: row => this.names().get(row.identity_label) ?? this.say(`kinds.${row.identity_kind}`) },
    { key: 'total_requests', label: this.say('requests'), kind: 'number' },
  ]);

  protected look(days: string): void {
    this.page.set(1);
    this.days.set(Number(days));
  }
  protected again(): void { this.turn.update(turn => turn + 1); }

  protected ask(key: ApiKeyUsageRow): void {
    this.done.set(null);
    this.failed.set(null);
    this.draft.set(key.requests_per_minute ? String(key.requests_per_minute) : '');
    this.asked.set(key);
  }

  protected save(): void {
    const key = this.asked();
    if (!key || this.busy()) return;
    const limit = parseQuota(this.draft());
    if (!limit.ok) {
      this.failed.set(this.say('invalidQuota', { max: this.format.number(MAX_KEY_QUOTA) }));
      return;
    }
    this.busy.set(true);
    this.failed.set(null);
    this.svc.setQuota(key.id, limit.value).subscribe({
      next: () => {
        this.busy.set(false);
        this.asked.set(null);
        this.done.set(this.say(limit.value ? 'quotaSaved' : 'quotaCleared', { name: key.name }));
        this.again();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private say(key: string, args?: Record<string, string>): string { return this.lang.translate(`apiUsage.${key}`, args); }
}
