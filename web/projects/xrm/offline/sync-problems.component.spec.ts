import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LangService } from '@attome/base';
import { describe, expect, it, vi } from 'vitest';
import { OfflineQueueService } from './offline-queue.service';
import { SyncProblemsComponent } from './sync-problems.component';
import { SyncProblem, SyncService } from './sync.service';

// B18-T14: the problems a sync left are shown, the first conflict in the dialog.
describe('SyncProblemsComponent', () => {
  const op = { seq: 1, client_op_id: 'op-1', kind: 'update', entity: 'contact', id: 'c1', changed: { job_title: 'Mine' } };
  const conflict = {
    result: { client_op_id: 'op-1', status: 'conflict', id: 'c1', row_version: 4, server_values: { job_title: 'Theirs' } },
    op,
  } as unknown as SyncProblem;
  const rejected = {
    result: { client_op_id: 'op-2', status: 'rejected', id: 'c2', code: 'forbidden', message: 'No access' },
    op: { ...op, seq: 2, client_op_id: 'op-2', id: 'c2' },
  } as unknown as SyncProblem;

  function render(problems: SyncProblem[]) {
    const list = signal(problems);
    const sync = {
      problems: list,
      dismiss: vi.fn((p: SyncProblem) => list.update(all => all.filter(x => x !== p))),
      sync: vi.fn(async () => true),
    };
    TestBed.configureTestingModule({
      imports: [SyncProblemsComponent],
      providers: [
        provideRouter([]),
        { provide: SyncService, useValue: sync },
        { provide: OfflineQueueService, useValue: { enqueue: vi.fn(async (o: unknown) => ({ ...(o as object), seq: 9 })) } },
        { provide: LangService, useValue: { translate: (key: string) => key } },
      ],
    });
    const fixture = TestBed.createComponent(SyncProblemsComponent);
    fixture.detectChanges();
    return { fixture, sync, el: fixture.nativeElement as HTMLElement };
  }

  it('renders nothing while every change applied', () => {
    const { el } = render([]);
    expect(el.querySelector('[data-testid="offline-conflict"]')).toBeNull();
    expect(el.querySelector('[data-testid="offline-sync-errors"]')).toBeNull();
  });

  it('opens the first conflict, and a resolution syncs again', () => {
    const { fixture, sync, el } = render([conflict, rejected]);
    expect(el.querySelector('[data-testid="offline-conflict"]')).not.toBeNull();
    expect(el.querySelectorAll('[data-testid="offline-sync-error"]').length).toBe(1);
    fixture.componentInstance.resolved(conflict);
    fixture.detectChanges();
    expect(sync.dismiss).toHaveBeenCalledWith(conflict);
    expect(sync.sync).toHaveBeenCalled();
    expect(el.querySelector('[data-testid="offline-conflict"]')).toBeNull();
  });
});
