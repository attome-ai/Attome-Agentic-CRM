import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';

/** `recycle_bin::BinSetting`. */
export interface BinSetting {
  entity: string;
  require_reason: boolean;
  retention_days: number | null;
  alert_threshold: number;
  hard_delete_needs_approval: boolean;
}

/**
 * The retention choices: `null` follows the deployment's purge grace; the
 * route takes 1 to 3,650 days, so there is no "forever".
 */
export const RETENTION_CHOICES: readonly (number | null)[] = [null, 7, 30, 365, 2555];

/**
 * A18-T9: one entity's recycle-bin rules (`PUT /api/v1/admin/bin-settings/{entity}`):
 * how long deleted records stay, whether deleting needs a reason, how many
 * deletes in ten minutes alert the administrators, and whether a permanent
 * delete waits for a second person.
 */
@Component({
  selector: 'xrm-bin-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <form class="card field-stack" (submit)="$event.preventDefault(); save()" data-bin-settings>
      <p class="muted">{{ 'binSettings.hint' | translate }}</p>
      <label class="field">
        <span>{{ 'binSettings.retention' | translate }}</span>
        <select data-testid="bin-retention" (change)="retention.set($any($event.target).value ? +$any($event.target).value : null)">
          @for (days of choices(); track days) {
            <option [value]="days ?? ''" [selected]="days === retention()">
              {{ days === null ? ('binSettings.retentionDefault' | translate) : ('binSettings.retentionDays' | translate: { days: format.number(days) }) }}
            </option>
          }
        </select>
      </label>
      <label class="field">
        <span>{{ 'binSettings.alertThreshold' | translate }}</span>
        <input type="number" min="1" max="100000" required data-testid="bin-threshold" [value]="threshold()" (input)="threshold.set(+$any($event.target).value)" />
        <span class="hint">{{ 'binSettings.alertHint' | translate }}</span>
      </label>
      <label class="checkbox-row"><input type="checkbox" role="switch" data-testid="bin-reason" [checked]="requireReason()" (change)="requireReason.set($any($event.target).checked)" />{{ 'binSettings.requireReason' | translate }}</label>
      <label class="checkbox-row"><input type="checkbox" role="switch" data-testid="bin-approval" [checked]="approval()" (change)="approval.set($any($event.target).checked)" />{{ 'binSettings.hardDeleteApproval' | translate }}</label>
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (saved()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'binSettings.saved' | translate }}</p> }
      <div class="btn-row"><button type="submit" class="btn-primary" [disabled]="busy() || !(threshold() >= 1)">{{ 'binSettings.save' | translate }}</button></div>
    </form>
  `,
})
export class BinSettingsComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  protected readonly format = inject(LocalFormat);

  /** Entity logical name. */
  readonly entity = input.required<string>();

  readonly retention = signal<number | null>(null);
  /** The days as the server has them. */
  private readonly kept = signal<number | null>(null);
  /** The usual periods, and one set through the API that is none of them. */
  readonly choices = computed(() => (RETENTION_CHOICES.includes(this.kept()) ? RETENTION_CHOICES : [...RETENTION_CHOICES, this.kept()].sort(byDays)));
  readonly requireReason = signal(false);
  readonly approval = signal(false);
  readonly threshold = signal(100);
  readonly busy = signal(false);
  readonly saved = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    effect(() => this.load(this.entity()));
  }

  private load(entity: string): void {
    this.sdk.get<{ items: BinSetting[] }>('/api/v1/admin/bin-settings').subscribe({
      next: page => this.apply(page.items.find(s => s.entity === entity)),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  private apply(setting: BinSetting | undefined): void {
    const retention = setting?.retention_days ?? null;
    this.kept.set(retention);
    this.retention.set(retention);
    this.requireReason.set(setting?.require_reason ?? false);
    this.approval.set(setting?.hard_delete_needs_approval ?? false);
    this.threshold.set(setting?.alert_threshold ?? 100);
  }

  save(): void {
    this.busy.set(true);
    this.saved.set(false);
    this.error.set(null);
    this.sdk.put<BinSetting>(
      `/api/v1/admin/bin-settings/${encodeURIComponent(this.entity())}`,
      { body: {
      require_reason: this.requireReason(),
      retention_days: this.retention(),
      alert_threshold: Number(this.threshold()),
      hard_delete_needs_approval: this.approval(),
    } },
    ).subscribe({
      next: setting => { this.busy.set(false); this.saved.set(true); this.apply(setting); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}

/** The default (`null`) first, then shortest to longest. */
function byDays(a: number | null, b: number | null): number {
  return (a ?? -1) - (b ?? -1);
}
