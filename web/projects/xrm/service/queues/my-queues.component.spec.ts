import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { MyQueuesComponent } from './my-queues.component';
import { MyQueuesService, groupByQueue, missingStarters, type QueueItemRow } from './my-queues.service';

const item = (id: string, queue: string, priority: string, entered: string): QueueItemRow => ({
  id, queue_ref: queue, record_entity: 'service_ticket', record_id: `t-${id}`, priority, status: 'waiting', assigned_ref: null, entered_at: entered,
});

describe('my queues (G4-T3)', () => {
  it('groups open items by queue, by priority then age, and leaves out empty queues', () => {
    const groups = groupByQueue(
      [{ id: 'q2', name: 'Billing' }, { id: 'q1', name: 'Access' }, { id: 'q3', name: 'Empty' }],
      [
        item('a', 'q2', 'low', '2026-10-01T00:00:00Z'),
        item('b', 'q2', 'critical', '2026-10-03T00:00:00Z'),
        item('c', 'q2', 'critical', '2026-10-02T00:00:00Z'),
        item('d', 'q1', 'medium', '2026-10-01T00:00:00Z'),
      ],
    );
    expect(groups.map(g => g.queue.name)).toEqual(['Access', 'Billing']);
    expect(groups[1].items.map(i => i.id)).toEqual(['c', 'b', 'a']);
  });

  it('adds only the starter queues not there yet, by either name', () => {
    const missing = missingStarters('hr', [{ id: '1', name: 'payroll' }, { id: '2', name: 'الإجازات' }]);
    expect(missing.map(s => s.en)).toEqual(['Onboarding', 'Employee Relations']);
    expect(missingStarters('it', []).length).toBe(4);
  });

  const queue = (id: string, name: string) => ({ id, data: { name } });
  const row = (id: string, queue_ref: string) => ({ id, data: {
    queue_ref, record_entity: 'service_ticket', record_id: `t-${id}`, priority: 'high', status: 'waiting', entered_at: '2026-10-27T08:00:00Z',
  } });

  function create({ queues = [queue('q1', 'Service Desk'), queue('q2', 'Billing')], allowed = ['read', 'create'], only }: { queues?: unknown[]; allowed?: string[]; only?: string } = {}) {
    const entities = {
      list: vi.fn((entity: string, ..._: unknown[]) => of({ data: entity === 'queue' ? queues : [row('i1', 'q1'), row('i2', 'q1'), row('i3', 'q2')] })),
      getSchema: vi.fn(() => of({ allowed_actions: allowed })),
      create: vi.fn((..._: unknown[]) => of({})),
    };
    const post = vi.fn((path: string, ..._: unknown[]) => (path.includes('i2') ? throwError(() => ({ status: 409 })) : of({})));
    TestBed.configureTestingModule({
      imports: [MyQueuesComponent],
      providers: [...pageProviders({ post }), { provide: EntityService, useValue: entities }],
    });
    const fixture = TestBed.createComponent(MyQueuesComponent);
    if (only) fixture.componentRef.setInput('queue', only);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, page: fixture.componentInstance, el, post, entities, find: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  }

  it('counts each bulk move, a refusal as failed', () => {
    create();
    const outcomes: unknown[] = [];
    TestBed.inject(MyQueuesService).bulk(['a', 'bad', 'b'], id => (id === 'bad' ? throwError(() => new Error('409')) : of({}))).subscribe(o => outcomes.push(o));
    expect(outcomes).toEqual([{ done: 2, failed: 1 }]);
  });

  // regression: what can be done with items showed, switched off, with nothing chosen.
  it('offers what can be done only once something is chosen', () => {
    const { fixture, el, post, find } = create();
    expect(find('mq-pick')).toBeNull();
    el.querySelector<HTMLInputElement>('[data-queue="q1"] .section-header input')!.click();
    fixture.detectChanges();
    expect(find('mq-pick')).not.toBeNull();
    expect(find('mq-transfer')).toBeNull();
    find('mq-pick')!.click();
    fixture.detectChanges();
    expect(post.mock.calls.map(c => c[0])).toEqual(['/api/v1/queue-items/i1/pick', '/api/v1/queue-items/i2/pick']);
    expect(find('mq-outcome')?.textContent).toContain('myQueues.partly');
    expect(find('mq-pick')).toBeNull();
  });

  it('names the work and shows one queue alone when the address asks for it', () => {
    const { el } = create({ only: 'q2' });
    expect([...el.querySelectorAll('[data-queue]')].map(e => e.getAttribute('data-queue'))).toEqual(['q2']);
    expect(el.querySelector('[data-item="i3"] a')?.textContent).toContain('name of t-i3');
  });

  it('starts with ready-made queues, for those who may add one', () => {
    const { el, entities } = create({ queues: [] });
    el.querySelector<HTMLButtonElement>('[data-starter="it"]')!.click();
    expect(entities.create).toHaveBeenCalledTimes(4);
    TestBed.resetTestingModule();
    expect(create({ queues: [], allowed: ['read'] }).el.querySelector('[data-starter]')).toBeNull();
  });
});
