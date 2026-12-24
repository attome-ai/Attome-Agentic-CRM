import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { concatMap, count, filter, forkJoin, from, map } from 'rxjs';

import { jobName } from '../job-names';

/** `attome_api::jobs_admin::DeadLetterJobSummary`. */
export interface FailedJob {
  id: string;
  variant: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  run_at: string;
  done_at: string | null;
}

/** `attome_api::jobs_admin::JobLane`. */
export interface JobQueue {
  queue: 'fast' | 'batch';
  pending: number;
  running: number;
  retrying: number;
  dead_letters: number;
  oldest_pending_age_secs?: number | null;
  done_last_hour: number;
  failed_last_hour: number;
  failure_rate_last_hour?: number | null;
}

/** Jobs of one kind that failed for one reason. */
export interface SameFailure {
  key: string;
  variant: string;
  reason: string;
  ids: string[];
  last: string;
}

/** The failed jobs, those of one kind and one reason together. */
export function sameFailures(jobs: readonly FailedJob[]): SameFailure[] {
  const groups = new Map<string, SameFailure>();
  for (const job of jobs) {
    const reason = job.last_error ?? '';
    const key = `${job.variant}|${reason}`;
    const at = job.done_at ?? job.run_at;
    const group = groups.get(key);
    if (!group) groups.set(key, { key, variant: job.variant, reason, ids: [job.id], last: at });
    else {
      group.ids.push(job.id);
      if (at > group.last) group.last = at;
    }
  }
  return [...groups.values()];
}

/**
 * Z7-T6: background jobs that failed every attempt, those with the same cause
 * in one row, and the two queues they come from.
 */
@Component({
  selector: 'xrm-failed-jobs',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'failedJobs.title' | translate" [lead]="'failedJobs.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table rowKey="key" testId="failed-jobs" sort="-last" [columns]="columns()" [rows]="groups()" [error]="jobs.error()"
                       [label]="'failedJobs.title' | translate" [emptyHeading]="'failedJobs.none' | translate" [emptyText]="'failedJobs.noneText' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="groups()" let-group>
          <button type="button" class="btn btn-sm" [attr.data-retry]="group.variant" [disabled]="busy()" (click)="retry(group)">
            {{ (group.ids.length > 1 ? 'failedJobs.retryAll' : 'failedJobs.retry') | translate: { n: format.number(group.ids.length) } }}</button>
        </ng-template>
      </base-data-table>

      <h2>{{ 'failedJobs.queues' | translate }}</h2>
      <base-data-table rowKey="queue" testId="job-queues" [columns]="queueColumns()" [rows]="queues.value()?.items" [error]="queues.error()"
                       [label]="'failedJobs.queues' | translate" (retry)="reload()" />
    </section>
  `,
})
export class FailedJobsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly jobs = answerTo(() => this.turn() + 1, () => forkJoin((['fast', 'batch'] as const).map(queue =>
    this.sdk.get<{ items: FailedJob[] }>('/api/v1/admin/jobs/dead-letter', { query: { queue, page_size: '200' } }))).pipe(
    map(pages => pages.flatMap(page => page.items))));
  protected readonly queues = answerTo(() => this.turn() + 1, () => this.sdk.get<{ items: JobQueue[] }>('/api/v1/admin/jobs/lanes'));
  protected readonly groups = computed(() => {
    const jobs = this.jobs.value();
    return jobs && sameFailures(jobs);
  });
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<SameFailure>[]>(() => [
    { key: 'variant', label: this.say('job'), value: group => jobName(group.variant, this.lang.current()) },
    { key: 'reason', label: this.say('reason'), value: group => this.reason(group.reason) },
    { key: 'times', label: this.say('times'), kind: 'number', value: group => group.ids.length },
    { key: 'last', label: this.say('last'), kind: 'moment' },
  ]);

  protected readonly queueColumns = computed<DataColumn<JobQueue>[]>(() => [
    { key: 'queue', label: this.say('queue'), value: row => this.say(row.queue), note: row => this.say(`${row.queue}Note`) },
    { key: 'pending', label: this.say('pending'), kind: 'number' },
    { key: 'running', label: this.say('running'), kind: 'number' },
    { key: 'retrying', label: this.say('retrying'), kind: 'number' },
    { key: 'dead_letters', label: this.say('dead'), kind: 'number' },
    { key: 'oldest', label: this.say('oldest'), kind: 'number', value: row => row.oldest_pending_age_secs, written: row => this.format.duration((row.oldest_pending_age_secs ?? 0) * 1000) },
    { key: 'rate', label: this.say('rate'), kind: 'number', value: row => row.failure_rate_last_hour, written: row => this.format.percent(row.failure_rate_last_hour) },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** Runs a group's jobs again, one after the other. */
  protected retry(group: SameFailure): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    from(group.ids).pipe(
      concatMap(id => this.sdk.post<{ replayed: boolean }>(`/api/v1/admin/jobs/${encodeURIComponent(id)}/replay`, { body: {} })),
      filter(answer => answer.replayed),
      count(),
    ).subscribe({
      next: n => {
        this.busy.set(false);
        this.done.set(this.lang.translate('failedJobs.again', { count: n, n: this.format.number(n) }));
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
        this.reload();
      },
    });
  }

  private say(key: string): string { return this.lang.translate(`failedJobs.${key}`); }

  private reason(text: string): string {
    if (!text) return this.say('noReason');
    return text === 'internal error' ? this.say('internal') : text;
  }
}
