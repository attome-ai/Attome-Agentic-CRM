import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { SdkService, TranslatePipe } from '@attome/base';
import { MenuService } from '@attome/xrm/core/admin/data';

/** `system_health::SystemStatus`. */
export interface SystemStatus {
  read_only: boolean;
  degraded: { feature: string; message_key: string }[];
}

/** The pages that work with AI. */
const AI_PAGES = /^\/xrm\/(ai|model\/agents)(\/|\?|$)/;

/** How often the status is read again. */
export const STATUS_POLL_MS = 30_000;

/** AB11-T9: `attome_ops::public_status::StatusBanner`. */
export interface OpsNotice {
  kind: 'incident' | 'maintenance';
  id: string;
  title: string;
  impact?: string | null;
  starts_at: string;
  ends_at?: string | null;
}

/** AB11-T9: how often the status page notice is read again. */
export const OPS_NOTICE_POLL_MS = 60_000;

/**
 * AB5-T9: tells the person what is down or slow right now, and when changes
 * are refused, from `GET /api/v1/system/status`, read every 30 seconds.
 * AB11-T9: the same bar carries the status page's notice (the worst open
 * incident or maintenance within a day, `GET /api/v1/ops/status/banner`),
 * read every minute while the tab is visible and dismissible per notice.
 * Shows nothing while all is well (a 204, or no ops module). That AI does not
 * answer is said on its own pages; the assistant says it when it is asked.
 */
@Component({
  selector: 'xrm-status-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (notice(); as n) {
      @if (n.id !== dismissed()) {
        <div class="notice" [attr.data-tone]="n.kind === 'incident' ? 'warning' : 'info'" role="status" [attr.data-ops-notice]="n.kind">
          <i class="las la-info-circle" aria-hidden="true"></i>
          <p>{{ (n.kind === 'incident' ? 'systemStatus.incident' : 'systemStatus.maintenance') | translate: { title: n.title } }}</p>
          <button type="button" class="icon-btn" data-dismiss (click)="dismissed.set(n.id)"
                  [attr.aria-label]="'systemStatus.dismiss' | translate">
            <i class="las la-times" aria-hidden="true"></i>
          </button>
        </div>
      }
    }
    @if (readOnly() || degraded().length) {
      <div class="notice" data-tone="warning" role="status" data-status-banner>
        <i [class]="readOnly() ? 'las la-lock' : 'las la-exclamation-triangle'" aria-hidden="true"></i>
        <div>
          @if (readOnly()) { <p data-read-only><strong>{{ 'systemStatus.readOnly' | translate }}</strong></p> }
          @for (d of degraded(); track d.feature) { <p [attr.data-feature]="d.feature">{{ d.message_key | translate }}</p> }
        </div>
      </div>
    }
  `,
  styles: `p { margin: 0; }`,
})
export class StatusBannerComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly menu = inject(MenuService);

  readonly status = signal<SystemStatus | null>(null);
  protected readonly readOnly = computed(() => this.status()?.read_only ?? false);
  protected readonly degraded = computed(() =>
    (this.status()?.degraded ?? []).filter(d => d.feature !== 'ai' || AI_PAGES.test(this.menu.url())));
  readonly notice = signal<OpsNotice | null>(null);
  /** The notice the person closed; a new notice shows again. */
  readonly dismissed = signal<string | null>(null);

  ngOnInit(): void {
    this.refresh();
    this.refreshNotice();
    const timer = setInterval(() => this.refresh(), STATUS_POLL_MS);
    const noticeTimer = setInterval(() => this.refreshNotice(), OPS_NOTICE_POLL_MS);
    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
      clearInterval(noticeTimer);
    });
  }

  /** Reads the status page notice, unless the tab is hidden; nothing (204) clears it. */
  refreshNotice(): void {
    if (typeof document !== 'undefined' && document.hidden) return;
    this.sdk.get<OpsNotice | null>('/api/v1/ops/status/banner').subscribe({
      next: notice => this.notice.set(notice && notice.id ? notice : null),
      error: () => this.notice.set(null),
    });
  }

  /** Reads the status again; a failed read keeps what was shown. */
  refresh(): void {
    this.sdk.get<SystemStatus>('/api/v1/system/status').subscribe({
      next: status => this.status.set(status),
      error: () => undefined,
    });
  }
}
