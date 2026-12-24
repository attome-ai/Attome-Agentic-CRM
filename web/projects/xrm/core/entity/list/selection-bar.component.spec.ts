import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import type { EntityRecord } from '@attome/xrm';
import { EntityRouteRegistry, EntityRouteOverride } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, openedList, testAnswer } from '../../../testing/list';
import { RecordRemoval } from './record-removal';
import { SelectionBarComponent } from './selection-bar.component';

const record = (id: string, data: Record<string, unknown> = {}): EntityRecord => ({ id, entity_id: 'e1', data, created_at: '', updated_at: '', row_version: 1 });
const many = (count: number, data?: Record<string, unknown>) => Array.from({ length: count }, (_, i) => record(`r${i}`, data));

describe('SelectionBarComponent', () => {
  const dialogs = { confirm: vi.fn(async (_ask: { message: string }) => true), error: vi.fn(async () => undefined) };
  const removal = {
    busy: () => false, remove: vi.fn(async () => true), restore: vi.fn(async () => true), removeForGood: vi.fn(async () => true), tell: vi.fn(),
    each: vi.fn(async (ids: readonly string[], act: (id: string) => unknown) => { ids.forEach(act); return ids.length; }),
  };
  beforeEach(() => vi.clearAllMocks());

  function create(records: EntityRecord[], list: TestList = {}, special: Partial<EntityRouteOverride> = {}) {
    TestBed.configureTestingModule({
      imports: [SelectionBarComponent],
      providers: [
        ...listProviders(list, {}, { post: () => of({}), get: () => of({ items: [] }) }).providers,
        { provide: DialogService, useValue: dialogs }, { provide: RecordRemoval, useValue: removal },
        { provide: EntityRouteRegistry, useValue: { get: () => special } },
      ],
    });
    const query = openedList();
    query.take(testAnswer(list));
    const fixture = TestBed.createComponent(SelectionBarComponent);
    fixture.componentRef.setInput('query', query);
    fixture.componentRef.setInput('records', records);
    fixture.componentRef.setInput('wholePage', true);
    const said = { changed: 0, everything: 0 };
    fixture.componentInstance.changed.subscribe(() => said.changed++);
    fixture.componentInstance.everything.subscribe(() => said.everything++);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const at = (testId: string) => el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    const click = async (selector: string) => { el.querySelector<HTMLElement>(selector)!.click(); await fixture.whenStable(); fixture.detectChanges(); };
    return { fixture, el, at, click, said };
  }

  it('says how many are meant, and offers the rest of the list', async () => {
    const { el, click, said } = create(many(2), { total: 75 });
    expect(el.querySelector('strong')?.textContent).toBe('recordList.chosen.count 2 2 ');
    await click('[data-testid="select-everything"]');
    expect(said.everything).toBe(1);
  });

  it('does not offer more records than one change takes', () => {
    expect(create(many(2), { total: 2001 }).at('select-everything')).toBeNull();
    TestBed.resetTestingModule();
    const { at } = create(many(501));
    expect(at('bulk-edit')?.disabled).toBe(true);
    expect(at('bulk-edit')?.title).toBe('recordList.chosen.tooMany 500 500 ');
  });

  // negative: nobody is offered what they may not do.
  it('offers only what the person may do', () => {
    const { at } = create(many(1), { allowed: ['read', 'update'] });
    expect(at('bulk-edit')).toBeNull();
    expect(at('delete-chosen')).toBeNull();
  });

  it('deletes a few one by one, and many as one operation whose size is said first', async () => {
    const few = create(many(3));
    await few.click('[data-testid="delete-chosen"]');
    expect(removal.remove).toHaveBeenCalledWith('deal', ['r0', 'r1', 'r2']);
    expect(few.said.changed).toBe(1);
    TestBed.resetTestingModule();
    const lots = create(many(51));
    await lots.click('[data-testid="delete-chosen"]');
    expect(removal.remove).toHaveBeenCalledTimes(1);
    expect(lots.said.changed).toBe(0);
  });

  it('brings records back that are out of use, or removes them for good', async () => {
    const { at, click } = create(many(2, { is_active: false }));
    expect(at('delete-chosen')).toBeNull();
    await click('[data-testid="restore-chosen"]');
    expect(removal.restore).toHaveBeenCalledWith('deal', ['r0', 'r1']);
    await click('[data-testid="erase-chosen"]');
    expect(removal.removeForGood).toHaveBeenCalledWith('deal', ['r0', 'r1']);
  });

  it('runs what only these records can do: it asks, does it, and says what was done', async () => {
    const run = vi.fn(() => of(undefined));
    const convert = { key: 'convert', labelKey: 'lead.convert', confirmKey: 'lead.ask', doneKey: 'lead.done', run };
    const { click, said } = create(many(2), {}, { selectionActions: [convert, { key: 'never', labelKey: 'x', isVisible: () => false, run }] });
    dialogs.confirm.mockResolvedValueOnce(false);
    await click('[data-testid="convert"]');
    expect(run).not.toHaveBeenCalled();
    await click('[data-testid="convert"]');
    expect(run.mock.calls).toEqual([['r0', null], ['r1', null]]);
    expect(dialogs.confirm.mock.calls[0][0].message).toBe('lead.ask 2 2 ');
    expect(removal.tell).toHaveBeenCalledWith('lead.done 2 2 ');
    expect(said.changed).toBe(1);
  });

  it('asks which way where an action has several, and is off where it does not fit', async () => {
    const run = vi.fn(() => of(undefined));
    const { el, at, click } = create(many(3), {}, {
      selectionActions: [
        { key: 'decide', labelKey: 'x', choices: [{ key: 'spam', labelKey: 'reason.spam' }], run },
        { key: 'small', labelKey: 'y', most: 2, run },
        { key: 'open', labelKey: 'z', isEnabled: () => false, run },
      ],
    });
    expect(at('small')?.disabled).toBe(true);
    expect(at('open')?.disabled).toBe(true);
    expect(el.querySelector('[data-choice="spam"]')).not.toBeNull();
    await click('[data-choice="spam"]');
    expect(run).toHaveBeenCalledWith('r0', 'spam');
  });
});
