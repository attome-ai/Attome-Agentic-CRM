import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import type { Page } from '@attome/base';

/** M12-T4: one batch job the caller started (`GET /api/v1/jobs`). */
export interface MyJob {
  id: string;
  name: string;
  status: 'running' | 'finished' | 'cancelled' | string;
  done: number;
  total: number | null;
  cancel_requested: boolean;
  created_at: string;
  finished_at: string | null;
}

/** How often a running job's progress is read again, in milliseconds. */
export const MY_JOBS_REFRESH_MS = 5000;

/**
 * M12-T4 — "My background work": the long jobs this person started (imports,
 * bulk edits, exports, merges), newest first, with their progress, and a
 * Cancel for one still running. Cancelling stops it after its current chunk;
 * what it already did stays done. While any job runs the list refreshes
 * every few seconds.
 */
@Component({
  selector: 'xrm-my-jobs',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MomentPipe, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'myJobs.title' | translate" [lead]="'myJobs.lead' | translate" />
      @if (failed(); as message) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
      }
      <section class="card">
        @if (error(); as message) {
          <base-message kind="error" [text]="message" (retry)="load()" />
        } @else if (loading()) {
          <base-message kind="loading" />
        } @else if (jobs().length) {
          <ul class="row-list">
            @for (job of jobs(); track job.id) {
              <li [attr.data-my-job]="job.id">
                <div class="row-text">
                  <strong dir="auto">{{ job.name }}</strong>
                  @if (job.total && job.status === 'running') {
                    <progress [value]="job.done" [max]="job.total" [attr.aria-label]="job.name"></progress>
                  }
                  <span class="row-note">
                    {{ (job.total ? 'myJobs.progress' : 'myJobs.done') | translate: { done: format.number(job.done), total: format.number(job.total ?? 0) } }},
                    {{ 'myJobs.started' | translate: { when: (job.created_at | moment) } }}
                  </span>
                </div>
                <base-status [state]="statusKey(job)" />
                @if (job.status === 'running' && !job.cancel_requested) {
                  <button type="button" class="btn btn-sm" [attr.data-my-job-cancel]="job.id" [disabled]="cancelling() === job.id" (click)="cancel(job)">{{ 'myJobs.cancel' | translate }}</button>
                }
              </li>
            }
          </ul>
        } @else {
          <base-message kind="empty" icon="las la-tasks" [heading]="'myJobs.empty' | translate" [text]="'myJobs.emptyText' | translate" data-my-jobs-empty />
        }
      </section>
    </div>
  `,
})
export class MyJobsComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly destroyRef = inject(DestroyRef);
  readonly format = inject(LocalFormat);

  readonly jobs = signal<MyJob[]>([]);
  readonly loading = signal(true);
  /** Why the list could not be loaded. */
  readonly error = signal<string | null>(null);
  /** Why a job was not cancelled. */
  readonly failed = signal<string | null>(null);
  readonly cancelling = signal<string | null>(null);
  readonly anyRunning = computed(() => this.jobs().some(j => j.status === 'running'));

  private timer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.stopTimer());
    this.load();
  }

  load(): void {
    this.sdk.get<Page<MyJob>>('/api/v1/jobs', { query: { page_size: '50' } }).subscribe({
      next: page => {
        this.jobs.set(page.items);
        this.error.set(null);
        this.loading.set(false);
        this.schedule();
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  cancel(job: MyJob): void {
    this.cancelling.set(job.id);
    this.failed.set(null);
    this.sdk.post<MyJob>(`/api/v1/jobs/${job.id}/cancel`, { body: {} }).subscribe({
      next: updated => {
        this.cancelling.set(null);
        this.jobs.update(list => list.map(j => (j.id === updated.id ? { ...j, ...updated } : j)));
      },
      error: (e: ApiError) => {
        this.cancelling.set(null);
        this.failed.set(this.lang.errorText(e));
        this.load();
      },
    });
  }

  statusKey(job: MyJob): string {
    if (job.status === 'running' && job.cancel_requested) return 'stopping';
    return ['running', 'finished', 'cancelled'].includes(job.status) ? job.status : 'running';
  }

  private schedule(): void {
    this.stopTimer();
    if (!this.anyRunning()) return;
    this.timer = setTimeout(() => this.load(), MY_JOBS_REFRESH_MS);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
