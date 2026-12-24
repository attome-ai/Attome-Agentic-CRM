import { TestBed } from '@angular/core/testing';
import { ApprovalWords } from '@attome/xrm/core/shipped-names';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import type { WorkItem } from './work-item';
import { WorkListComponent } from './work-list.component';
import { WorkService } from './work.service';

const actions = (...keys: string[]) => keys.map(key => ({ key, method: 'POST', route: `/api/v1/x/${key}` }));
const ITEMS: WorkItem[] = [
  { provider: 'approvals', source_entity: 'approval_request', record_id: 'r1', title: 'raw', kind: 'discount', about: { entity: 'quote', record_id: 'q1', name: 'Q-7' },
    asked_by: 'Omar', since: '2020-01-01T00:00:00Z', state: 'pending', actions: actions('approve', 'reject'), row_version: 2 },
  { provider: 'activities', source_entity: 'activity', record_id: 'a1', title: 'Call Huda', kind: 'call', due_date: '2020-01-01T00:00:00Z', state: 'open', actions: actions('complete') },
  { provider: 'service', source_entity: 'service_ticket', record_id: 't1', title: 'No cooling', reference: 'T-9', priority: 'critical', state: 'open', actions: [] },
];

describe('WorkListComponent', () => {
  const work = { decide: vi.fn((..._: unknown[]) => of({})), finish: vi.fn((..._: unknown[]) => of({})) };
  beforeEach(() => vi.clearAllMocks());

  function create(inputs: Record<string, unknown> = {}) {
    TestBed.configureTestingModule({
      imports: [WorkListComponent],
      providers: [
        ...pageProviders({}), { provide: WorkService, useValue: work },
        { provide: ApprovalWords, useValue: { about: (kind: string, name?: string | null) => `${kind} for ${name}` } },
      ],
    });
    const fixture = TestBed.createComponent(WorkListComponent);
    for (const [name, value] of Object.entries({ items: ITEMS, ...inputs })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const done = vi.fn();
    fixture.componentInstance.done.subscribe(done);
    return {
      fixture, el, done, row: (at: number) => el.querySelectorAll<HTMLElement>('[data-testid="work-item"]')[at],
      click: (id: string) => { el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click(); fixture.detectChanges(); },
    };
  }

  it('says what each is, who it is from and when it wants attention', () => {
    const { row } = create();
    const text = (at: number) => row(at).textContent?.replace(/\s+/g, ' ').trim();
    expect(text(0)).toContain('discount for Q-7');
    expect(text(0)).toContain('work.askedBy Omar');
    expect(row(0).querySelector('.chip')?.getAttribute('data-tone')).toBe('warning');
    expect(row(1).querySelector('.chip')?.getAttribute('data-tone')).toBe('danger');
    expect(text(2)).toContain('work.ticket T-9');
    expect(row(2).querySelector('.chip')?.textContent?.trim()).toBe('Critical');
  });

  it('offers what the person may do, else the way to the record', () => {
    const { row } = create();
    expect(row(0).querySelector('[data-testid="work-approve"]')).not.toBeNull();
    expect(row(1).querySelector('[data-testid="work-finish"]')).not.toBeNull();
    expect(row(2).querySelector('.work-actions a')?.getAttribute('href')).toBe('/xrm/entity/service_ticket/form?id=t1');
  });

  it('approves in one press, and asks before declining', () => {
    const { click, done, fixture } = create();
    click('work-approve');
    expect(work.decide).toHaveBeenCalledWith(ITEMS[0], 'approve');
    expect(done).toHaveBeenCalledWith(ITEMS[0]);

    click('work-decline');
    expect(work.decide).toHaveBeenCalledTimes(1);
    fixture.componentInstance.reason.set('Too much');
    click('work-decline-confirm');
    expect(work.decide).toHaveBeenLastCalledWith(ITEMS[0], 'reject', 'Too much');
  });

  it('keeps an item it could not deal with, and says why', () => {
    work.finish.mockReturnValueOnce(throwError(() => ({ kind: 'version_conflict' })) as never);
    const { click, done, row } = create();
    click('work-finish');
    expect(done).not.toHaveBeenCalled();
    expect(row(1).querySelector('[role="alert"]')?.textContent).toBe('work.changed');
  });

  it('lets only requests be ticked, to decide them together', () => {
    const { el, fixture } = create({ pickable: true });
    const boxes = el.querySelectorAll<HTMLInputElement>('[data-testid="work-pick"]');
    expect(boxes).toHaveLength(1);
    boxes[0].click();
    expect([...fixture.componentInstance.picked()]).toEqual(['r1']);
  });
});
