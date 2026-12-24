import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { logicalToUrlPath } from '@attome/xrm/core/entity';

/** `attome_ai::followup_routes::AiFollowupItem`. */
export interface AiFollowupItem {
  id: string;
  rule_id: string;
  entity: string;
  record_id: string;
  reason: 'stalled_deal' | 'overdue_task' | 'unanswered_customer' | string;
  status: string;
  window_start: string;
  created_at: string;
  row_version: number;
}

/** Whole days since `createdAt`, never below zero. */
export function ageInDays(createdAt: string, now: Date = new Date()): number {
  const days = Math.floor((now.getTime() - new Date(createdAt).getTime()) / 86_400_000);
  return Math.max(0, days);
}

/**
 * My follow-ups (roadmap AI4-T7): the stalled deals, overdue tasks and
 * unanswered customers the follow-up scan found on records I own, with a
 * link to each record and a dismiss button (sent with the item's
 * `row_version`, so a follow-up handled meanwhile is not dismissed twice).
 * Logical CSS only, so it mirrors in Arabic.
 */
@Component({
  selector: 'xrm-ai-followups',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack afu">
      <base-page-header [heading]="'aiFollowups.title' | translate" [lead]="'aiFollowups.intro' | translate" />
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      <ul class="afu-list">
        @for (item of items(); track item.id) {
          <li [attr.data-item]="item.id">
            <span class="afu-reason">{{ 'aiFollowups.reason.' + item.reason | translate }}</span>
            <a [routerLink]="recordPath(item)" [queryParams]="{ id: item.record_id }">{{ 'aiFollowups.open' | translate }}</a>
            <small>{{ 'aiFollowups.age' | translate: { days: age(item.created_at) } }}</small>
            <base-status [state]="item.status" [label]="'aiFollowups.status.' + item.status | translate" />
            <button type="button" (click)="dismiss(item)" [disabled]="busy()">{{ 'aiFollowups.dismiss' | translate }}</button>
          </li>
        } @empty {
          <li class="afu-muted">{{ 'aiFollowups.none' | translate }}</li>
        }
      </ul>
    </section>
  `,
  styles: [`
    :host { display: block; padding-block: 1rem; padding-inline: 1rem; }
    .afu { display: flex; flex-direction: column; gap: 0.75rem; max-inline-size: 60rem; }
    .afu h2 { margin-block: 0; font-size: var(--text-section); }
    .afu-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.375rem; }
    .afu-list li { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center;
      padding-block: 0.5rem; border-block-end: 1px solid var(--color-border); }
    .afu-reason { font-weight: 600; flex: 1 1 12rem; }
    .afu-list button { margin-inline-start: auto; }
    .afu-muted { color: var(--color-text-secondary); font-size: var(--text-label); }
    .afu-error { color: var(--color-danger); }
  `],
})
export class AiFollowupsComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  readonly items = signal<AiFollowupItem[]>([]);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly age = (createdAt: string) => ageInDays(createdAt);

  ngOnInit(): void {
    this.load();
  }

  recordPath(item: AiFollowupItem): string {
    return `/${logicalToUrlPath(item.entity)}/form`;
  }

  load(): void {
    this.sdk.get<{ items: AiFollowupItem[] }>('/api/v1/ai/follow-ups?page=1&page_size=100').subscribe({
      next: page => this.items.set(page.items),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  dismiss(item: AiFollowupItem): void {
    this.busy.set(true);
    this.sdk.post(
      `/api/v1/ai/follow-ups/${encodeURIComponent(item.id)}/dismiss`,
      { body: {} },
      { ifMatch: item.row_version },
    ).subscribe({
      next: () => { this.busy.set(false); this.load(); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
