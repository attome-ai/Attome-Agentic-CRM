import { TestBed } from '@angular/core/testing';
import { AccessService } from '@attome/xrm/core/access/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { DrillDetailComponent } from './drill-detail.component';
import { type DrillFreshness, DrillHistoryComponent, type DrillRun, type DrillSchedule, timesOf } from './drill-history.component';

const KINDS: DrillFreshness[] = [
  { kind: 'restore', status: 'stale', last_run_at: '2026-08-01T00:00:00Z', last_ok_run_at: '2026-08-01T00:00:00Z', period_days: 31, failing_checks: [] },
  { kind: 'failover', status: 'failed', last_run_at: '2026-10-01T00:00:00Z', last_ok_run_at: null, period_days: 31, failing_checks: ['sample_api_reads'] },
];
const RUN: DrillRun = {
  id: 'r-1', kind: 'restore', started_at: '2026-09-01T00:00:00Z', finished_at: '2026-09-01T00:20:00Z', overall_ok: true, restore_ok: true,
  provenance_ok: true, rpo_seconds: 60, rto_seconds: 600, data_size_bytes: 2_000_000, platform_version: '2.0.0', key_id: 'k', sha256: 's',
  uploaded_by: null, created_at: '2026-09-01T00:20:00Z',
};
const LATER: DrillRun = { ...RUN, id: 'r-2', finished_at: '2026-10-01T00:20:00Z', rpo_seconds: 30, rto_seconds: 1200 };
const RESTORE_OFF: DrillSchedule = {
  id: 'sch-1', kind: 'restore', cadence: 'monthly', enabled: false, next_due_at: null, last_run_id: null, row_version: 4, updated_by: null, updated_at: null,
};
const page = <T>(items: T[]) => ({ items, total: items.length, page: 1, page_size: 20 });

describe('DrillHistoryComponent (AB4-T11)', () => {
  async function open(privileges: string[] = [], runs = [LATER, RUN]) {
    let schedule = RESTORE_OFF;
    const get = vi.fn((url: string, _query?: unknown) => of(
      url === '/api/v1/ops/drills/freshness' ? page(KINDS) : url === '/api/v1/ops/drill-schedules' ? page([schedule]) : page(runs)));
    const patch = vi.fn((_url: string, _body: unknown, _version?: number) => {
      schedule = { ...RESTORE_OFF, enabled: true, next_due_at: '2026-11-01T00:00:00Z', row_version: 5 };
      return of(schedule);
    });
    TestBed.configureTestingModule({
      imports: [DrillHistoryComponent],
      providers: [
        ...pageProviders({ get, patch }),
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => privileges.includes(key) } },
      ],
    });
    const fixture = TestBed.createComponent(DrillHistoryComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root = fixture.nativeElement as HTMLElement;
    const at = <T extends HTMLElement>(id: string) => root.querySelector<T>(`[data-testid="${id}"]`);
    const rows = (id: string) => [...root.querySelectorAll(`[data-testid="${id}"] tbody tr`)].map(row => row.textContent ?? '');
    return { root, at, rows, settle, get, patch };
  }

  it('shows one row for each kind: how it stands, what failed and whether it is planned', async () => {
    const { root, rows } = await open();
    const [restore, failover] = rows('dh-kinds');
    for (const part of ['ops.drills.kind.restore', 'ops.drills.status.stale', '1 Aug 2026', 'ops.drills.off']) expect(restore).toContain(part);
    for (const part of ['ops.drills.status.failed', 'sample api reads']) expect(failover).toContain(part);
    expect(root.querySelector('[data-switch]')).toBeNull();
  });

  it('turns a schedule on with the version that was shown', async () => {
    const { root, rows, settle, patch } = await open(['ops.drill.manage']);
    root.querySelector<HTMLElement>('[data-switch="restore"]')?.click();
    await settle();
    expect(patch).toHaveBeenCalledWith('/api/v1/ops/drill-schedules/sch-1', { enabled: true }, 4);
    for (const part of ['ops.drills.cadence.monthly', '1 Nov 2026']) expect(rows('dh-kinds')[0]).toContain(part);
  });

  it('writes times in words, and draws them once only one kind is shown', async () => {
    const { root, at, rows, settle, get } = await open();
    for (const part of ['30 seconds', '20 mins', '2 MB']) expect(rows('dh-runs')[0]).toContain(part);
    expect(root.querySelector('attome-dashboard-chart')).toBeNull();
    const choice = at<HTMLSelectElement>('dh-kind');
    if (choice) choice.value = 'restore';
    choice?.dispatchEvent(new Event('change'));
    await settle();
    expect(get).toHaveBeenLastCalledWith('/api/v1/ops/drills', { page: '1', page_size: '20', kind: 'restore' });
    expect(root.querySelector('attome-dashboard-chart')).not.toBeNull();
  });

  it('names what was broken on purpose', async () => {
    const { rows } = await open([], [{ ...RUN, kind: 'chaos', overall_ok: false, fault: 'redis-down' }]);
    for (const part of ['ops.drills.kind.chaos', 'redis-down', 'ops.drills.failed']) expect(rows('dh-runs')[0]).toContain(part);
  });

  it('gives an auditor the evidence of a period', async () => {
    expect((await open()).at('dh-pack')).toBeNull();
    TestBed.resetTestingModule();
    const { at, settle } = await open(['ops.auditor.read']);
    at('dh-pack')?.click();
    await settle();
    const write = (id: string, value: string) => {
      const field = at<HTMLInputElement>(id);
      if (field) field.value = value;
      field?.dispatchEvent(new Event('input'));
    };
    write('dh-from', '2026-01-01');
    write('dh-to', '2026-03-31');
    await settle();
    expect(at<HTMLAnchorElement>('dh-pack-download')?.getAttribute('href')).toMatch(/\/api\/v1\/ops\/drills\/auditor-pack\?from=2026-01-01&to=2026-03-31$/);
    write('dh-to', '2025-12-31');
    await settle();
    expect(at('dh-pack-download')).toBeNull();
  });

  it('puts the times oldest first in one unit that fits', () => {
    expect(timesOf([RUN])).toBeNull();
    expect(timesOf([LATER, RUN])).toMatchObject({ unit: 'minute', by: 60, runs: [{ id: 'r-1' }, { id: 'r-2' }] });
  });
});

describe('DrillDetailComponent (AB4-T11)', () => {
  it('shows each check with its result and says who signed', async () => {
    const evidence = {
      ...RUN, drill_id: 'd-1', image_digest: null, overall_ok: false,
      checks: [{ name: 'database_restore', result: 'pass', detail: null }, { name: 'files_reconciled', result: 'fail', detail: '3 files are missing' }],
    };
    const get = vi.fn(() => of({ key_id: 'key-7', signature: 's', evidence }));
    TestBed.configureTestingModule({ imports: [DrillDetailComponent], providers: pageProviders({ get }) });
    const fixture = TestBed.createComponent(DrillDetailComponent);
    fixture.componentRef.setInput('id', 'r 1');
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(get).toHaveBeenCalledWith('/api/v1/ops/drills/r%201');
    expect(root.querySelector('[data-testid="dd-result"]')?.textContent).toContain('ops.drills.failed');
    const rows = [...root.querySelectorAll('[data-testid="dd-checks"] tbody tr')].map(row => row.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain('3 files are missing');
    for (const part of ['20 mins', '1 min', 'key-7']) expect(root.textContent).toContain(part);
  });
});
