import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { jobName } from '../job-names';
import { type FailedJob, FailedJobsComponent, type JobQueue, sameFailures } from './failed-jobs.component';

const job = (id: string, variant: string, last_error: string | null, done_at: string): FailedJob =>
  ({ id, variant, attempts: 5, max_attempts: 5, last_error, run_at: '2026-12-22T07:00:00Z', done_at });

const FAST = [
  job('1', 'calendar_sync', 'internal error', '2026-12-22T08:00:00Z'),
  job('2', 'calendar_sync', 'internal error', '2026-12-22T09:00:00Z'),
  job('3', 'SendEmail', 'smtp connection refused', '2026-12-22T07:30:00Z'),
];
const QUEUES: JobQueue[] = [{
  queue: 'fast', pending: 4, running: 2, retrying: 1, dead_letters: 3,
  oldest_pending_age_secs: 750, done_last_hour: 30, failed_last_hour: 10, failure_rate_last_hour: 0.25,
}];

describe('FailedJobsComponent', () => {
  async function open() {
    const get = vi.fn((url: string, query?: Record<string, string>) =>
      of({ items: url.endsWith('/lanes') ? QUEUES : query?.['queue'] === 'fast' ? FAST : [] }));
    const post = vi.fn((_url: string, _body: unknown) => of({ replayed: true }));
    TestBed.configureTestingModule({ imports: [FailedJobsComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(FailedJobsComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, page: fixture.nativeElement as HTMLElement, post };
  }

  it('puts jobs that failed in the same way into one row and runs them all again', async () => {
    const { fixture, page, post } = await open();
    const rows = [...page.querySelectorAll('[data-testid="failed-jobs"] tbody tr')].map(row => row.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Sync meetings with people's calendars");
    expect(rows[1]).toContain('smtp connection refused');
    page.querySelector<HTMLButtonElement>('[data-retry="calendar_sync"]')?.click();
    fixture.detectChanges();
    expect(post.mock.calls.map(call => call[0])).toEqual(['/api/v1/admin/jobs/1/replay', '/api/v1/admin/jobs/2/replay']);
    expect(page.querySelector('[role="status"]')?.textContent).toContain('failedJobs.again 2');
  });

  it('shows how long the oldest job of a queue has waited and how many failed', async () => {
    const { page } = await open();
    const queue = page.querySelector('[data-testid="job-queues"] tbody tr')?.textContent ?? '';
    expect(queue).toContain('13 min');
    expect(queue).toContain('25%');
  });

  it('groups by kind and reason, with the newest failure', () => {
    expect(sameFailures(FAST).map(group => [group.variant, group.ids.length, group.last])).toEqual([
      ['calendar_sync', 2, '2026-12-22T09:00:00Z'], ['SendEmail', 1, '2026-12-22T07:30:00Z'],
    ]);
  });

  it('knows a job however its code is spelled, and words a code it does not know', () => {
    expect(jobName('AiFollowupScan', 'en')).toBe(jobName('ai-followup-scan', 'en'));
    expect(jobName('calendar_sync', 'ar')).toBe('مزامنة الاجتماعات مع تقاويم الموظفين');
    expect(jobName('acme_nightly_job', 'en')).toBe('Acme nightly job');
  });
});
