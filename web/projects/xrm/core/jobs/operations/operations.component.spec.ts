import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { OPERATIONS_POLL_MS, type OperationSummary, OperationsComponent, controlsFor, progressPercent } from './operations.component';

const op = (id: string, status: string, extra: Partial<OperationSummary> = {}): OperationSummary => ({
  id, kind: 'mass', action: 'delete', entity: 'account', status, rows_done: 250, estimated_rows: 1000, started_by: 'u-1', reason: 'clean-up',
  created_at: '2026-10-28T10:00:00Z', finished_at: null, row_version: 3, seconds_left: 750, ...extra,
});

describe('OperationsComponent', () => {
  afterEach(() => vi.useRealTimers());

  async function open(items: OperationSummary[], agreed = true) {
    const get = vi.fn((_url: string, _query?: unknown) => of({ items, next_cursor: null }));
    const post = vi.fn((_url: string, _body: unknown, _write?: unknown) => of({}));
    const confirm = vi.fn(async () => agreed);
    TestBed.configureTestingModule({
      imports: [OperationsComponent],
      providers: [...pageProviders({ get, post }), { provide: DialogService, useValue: { confirm } }],
    });
    const fixture = TestBed.createComponent(OperationsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, page: fixture.nativeElement as HTMLElement, get, post, confirm };
  }

  it('says what is changed, how far it is, how long it takes and who started it', async () => {
    const { page } = await open([op('a', 'running')]);
    const row = page.querySelector('[data-testid="operations"] tbody tr')?.textContent ?? '';
    for (const part of ['operations.does.delete', 'account', 'Running', 'operations.of 250 1,000', '13 min', 'name of u-1', 'clean-up']) expect(row).toContain(part);
    expect(page.querySelector('progress')?.value).toBe(25);
  });

  it('pauses with the row version it saw, and asks before it cancels', async () => {
    const { page, post, confirm } = await open([op('a', 'running')], false);
    page.querySelector<HTMLButtonElement>('[data-control="pause"]')?.click();
    await Promise.resolve();
    expect(post).toHaveBeenCalledWith('/api/v1/mass/a/pause', {}, { ifMatch: 3 });
    page.querySelector<HTMLButtonElement>('[data-control="cancel"]')?.click();
    await Promise.resolve();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('looks again only while something is working', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const working = await open([op('a', 'running')]);
    expect(working.get).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(OPERATIONS_POLL_MS);
    working.fixture.detectChanges();
    expect(working.get).toHaveBeenCalledTimes(2);
    TestBed.resetTestingModule();
    const idle = await open([op('b', 'done')]);
    vi.advanceTimersByTime(3 * OPERATIONS_POLL_MS);
    idle.fixture.detectChanges();
    expect(idle.get).toHaveBeenCalledTimes(1);
  });

  it('offers what the state of an operation allows', () => {
    expect(['queued', 'running', 'paused', 'done', 'cancelled', 'undone'].map(status => controlsFor(op('x', status)).join())).toEqual(
      ['pause,cancel', 'pause,cancel', 'resume,cancel', 'undo', 'undo', '']);
    expect(controlsFor(op('f', 'running', { kind: 'bulk', row_version: null }))).toEqual([]);
  });

  it('knows a share only with a known total', () => {
    expect(progressPercent(op('a', 'running', { estimated_rows: null }))).toBeNull();
    expect(progressPercent(op('a', 'running', { rows_done: 0 }))).toBe(0);
    expect(progressPercent(op('a', 'running', { rows_done: 2000 }))).toBe(100);
  });
});
