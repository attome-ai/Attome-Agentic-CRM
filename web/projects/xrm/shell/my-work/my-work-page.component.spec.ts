import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_MENU, menuItem, menuProviders } from '../../testing/menu';
import { MyWorkPageComponent } from './my-work-page.component';
import type { WorkItem } from './work-item';
import { WorkService } from './work.service';

const request = (record_id: string): WorkItem => ({
  provider: 'approvals', source_entity: 'approval_request', record_id, title: record_id, state: 'pending', row_version: 1,
  actions: [{ key: 'approve', method: 'POST', route: '/api/v1/x' }, { key: 'reject', method: 'POST', route: '/api/v1/x' }],
});
const ITEMS = [request('r1'), request('r2')];

describe('MyWorkPageComponent', () => {
  const work = {
    overview: vi.fn((_limit?: number): Observable<unknown> => of({ items: ITEMS, counts: { approvals: 2, service: 0, project: 1 } })),
    list: vi.fn((_source: string, cursor?: string | null): Observable<unknown> => of(cursor ? { items: [request('r3')] } : { items: ITEMS, next_cursor: 'more' })),
    decideMany: vi.fn((..._: unknown[]): Observable<unknown> => of({ results: [{ id: 'r1', status: 'approved' }, { id: 'r2', status: 'skipped' }] })),
  };
  beforeEach(() => vi.clearAllMocks());

  function create(show?: string, menu = TEST_MENU) {
    TestBed.configureTestingModule({ imports: [MyWorkPageComponent], providers: [...menuProviders(menu), { provide: WorkService, useValue: work }] });
    const fixture = TestBed.createComponent(MyWorkPageComponent);
    fixture.componentRef.setInput('show', show);
    TestBed.tick();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, page: fixture.componentInstance, find: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  }

  it('shows everything that waits, and offers only the sources that hold something', () => {
    const { el } = create();
    expect(el.querySelectorAll('[data-testid="work-item"]')).toHaveLength(2);
    expect([...el.querySelectorAll('[data-source]')].filter(each => each.tagName === 'BUTTON').map(each => each.getAttribute('data-source'))).toEqual(['approvals', 'project']);
    expect(el.textContent).toContain('work.cut');
  });

  it('shows one source from the address, page by page', () => {
    const { page, fixture, el } = create('approvals');
    expect(work.list.mock.calls).toEqual([['approvals']]);
    page.loadMore();
    fixture.detectChanges();
    expect(work.list).toHaveBeenLastCalledWith('approvals', 'more');
    expect(el.querySelectorAll('[data-testid="work-item"]')).toHaveLength(3);
    expect(page.more()).toBeNull();
  });

  it('decides the ticked requests together, and keeps the ones that need more', () => {
    const { page, fixture, find } = create('approvals');
    page.picked.set(new Set(['r1', 'r2']));
    fixture.detectChanges();
    find('work-approve-many')!.click();
    fixture.detectChanges();
    expect(page.items().map(item => item.record_id)).toEqual(['r2']);
    expect(page.problems()).toEqual({ r2: 'work.decideAlone' });
    expect(page.counts()['approvals']).toBe(1);
    expect(find('work-notice')?.textContent).toContain('work.decidedMany 1 2');
  });

  it('asks before several are declined', () => {
    const { page, fixture, find } = create('approvals');
    page.picked.set(new Set(['r1']));
    fixture.detectChanges();
    find('work-decline-many')!.click();
    fixture.detectChanges();
    expect(work.decideMany).not.toHaveBeenCalled();
    find('work-decline-many-confirm')!.click();
    expect(work.decideMany).toHaveBeenCalledWith([ITEMS[0]], 'reject', '');
  });

  it('offers a new activity to those who may add one', () => {
    expect(create().find('work-add')).toBeNull();
    TestBed.resetTestingModule();
    const menu = [menuItem('CRM', '', [menuItem('Activities', '/xrm/entity/activity/list', [], { creates: 'Activity' })])];
    expect(create(undefined, menu).find('work-add')).not.toBeNull();
  });

  it('says when it could not be read, and when nothing waits', () => {
    work.overview.mockReturnValueOnce(throwError(() => ({ kind: 'internal' })));
    const { page, fixture, el } = create();
    expect(el.textContent).toContain('work.loadFailed');
    work.overview.mockReturnValueOnce(of({ items: [], counts: {} }));
    page.load();
    fixture.detectChanges();
    expect(el.textContent).toContain('work.nothing');
  });
});
