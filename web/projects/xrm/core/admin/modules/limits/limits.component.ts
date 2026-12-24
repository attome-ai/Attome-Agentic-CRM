import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { SettingsService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

/** `attome_api::limits_admin::LimitView`. */
export interface LimitView {
  key: string;
  purpose: string;
  kind: string;
  /** `boot_config` or `runtime_setting`. */
  scope: string;
  value: number;
  default: number;
  floor: number;
  ceiling: number;
  unit: string;
  hits_7d: number;
  peak_7d: number;
  warning: boolean;
}

/** The highest use of the last seven days as a share of the limit, 0 to 1. */
export function peakShare(limit: LimitView): number {
  return limit.value > 0 ? Math.min(1, limit.peak_7d / limit.value) : 0;
}

/** Whether `value` is a whole number inside the limit's range. */
export function inRange(limit: LimitView, value: number): boolean {
  return Number.isInteger(value) && value >= limit.floor && value <= limit.ceiling;
}

/**
 * AA9-T8: every limit the server keeps, how close anybody came to it in the
 * last seven days, and a way to change those that are settings. The others
 * stand in the configuration file.
 */
@Component({
  selector: 'xrm-limits',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'limitsPage.title' | translate" [lead]="'limitsPage.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table rowKey="key" testId="limits" [columns]="columns()" [rows]="limits.value()?.items" [error]="limits.error()" [label]="'limitsPage.title' | translate"
                       [searchLabel]="'limitsPage.search' | translate" [emptyHeading]="'limitsPage.none' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="limits.value()?.items" let-limit>
          @if (limit.scope === 'runtime_setting') {
            <button type="button" class="btn btn-sm" [attr.data-change]="limit.key" (click)="edit(limit)">{{ 'limitsPage.change' | translate }}</button>
          }
        </ng-template>
      </base-data-table>

      <base-modal testId="limit-change" [open]="editing() !== null" [heading]="heading()" (closed)="editing.set(null)">
        @if (editing(); as limit) {
          <form id="limit-form" class="field-stack" (submit)="$event.preventDefault(); save(limit)">
            <label class="field"><span>{{ unitOf(limit) }}</span>
              <input type="number" step="1" required data-testid="limit-value" [min]="limit.floor" [max]="limit.ceiling" [value]="draft()" (input)="draft.set($any($event.target).valueAsNumber)" />
              <span class="hint">{{ 'limitsPage.range' | translate: { floor: format.number(limit.floor), ceiling: format.number(limit.ceiling), usual: format.number(limit.default) } }}</span></label>
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </form>
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="editing.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="limit-form" class="btn btn-primary" data-testid="limit-save" [disabled]="busy() || !fits()">{{ 'limitsPage.save' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class LimitsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly settings = inject(SettingsService);
  protected readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly limits = answerTo(() => this.turn() + 1, () => this.sdk.get<{ items: LimitView[] }>('/api/v1/admin/limits'));
  protected readonly editing = signal<LimitView | null>(null);
  protected readonly draft = signal(0);
  protected readonly fits = computed(() => {
    const limit = this.editing();
    return limit !== null && inRange(limit, this.draft());
  });
  protected readonly heading = computed(() => {
    const limit = this.editing();
    return limit ? this.nameOf(limit) : '';
  });
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<LimitView>[]>(() => [
    { key: 'name', label: this.say('limit'), value: limit => this.nameOf(limit) },
    { key: 'value', label: this.say('value'), value: limit => this.written(limit, limit.value), note: limit => limit.scope === 'runtime_setting' ? null : this.say('inFile') },
    { key: 'peak', label: this.say('peak'), kind: 'number', value: peakShare, written: limit => this.format.percent(peakShare(limit)) },
    { key: 'hits_7d', label: this.say('refused'), kind: 'number' },
    { key: 'state', label: this.say('state'), kind: 'status', value: limit => limit.warning ? this.say('near') : null, tone: () => 'warning' },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected edit(limit: LimitView): void {
    this.draft.set(limit.value);
    this.done.set(null);
    this.failed.set(null);
    this.editing.set(limit);
  }

  protected save(limit: LimitView): void {
    if (this.busy() || !inRange(limit, this.draft())) return;
    this.busy.set(true);
    this.settings.putAdminSetting(`limits.${limit.key}`, 'deployment', this.draft()).subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.done.set(this.lang.translate('limitsPage.saved', { name: this.nameOf(limit) }));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  protected unitOf(limit: LimitView): string {
    return this.known(`unit.${limit.unit.replaceAll(' ', '_')}`) ?? this.names.shipped(limit.unit);
  }

  private nameOf(limit: LimitView): string {
    return this.known(`name.${limit.key}`) ?? this.names.shipped(limit.purpose);
  }

  /** A value with its unit: "100,000 a minute", "10 MB", "5 seconds". */
  private written({ unit }: LimitView, value: number): string {
    switch (unit) {
      case 'requests per minute': return this.lang.translate('limitsPage.perMinute', { n: this.format.number(value) });
      case 'bytes': return this.format.bytes(value);
      case 'milliseconds': return this.format.number(value / 1000, { style: 'unit', unit: 'second', unitDisplay: 'long' });
      case 'minutes': return this.format.duration(value * 60_000);
      case 'currency units per month': return value ? this.format.money(value) : this.say('noLimit');
      default: return this.format.number(value);
    }
  }

  private known(key: string): string | null {
    const words = this.say(key);
    return words === `limitsPage.${key}` ? null : words;
  }

  private say(key: string): string { return this.lang.translate(`limitsPage.${key}`); }
}
