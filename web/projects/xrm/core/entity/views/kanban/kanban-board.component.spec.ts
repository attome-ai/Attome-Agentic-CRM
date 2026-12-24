import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, openedList, testChoice, testColumn, testField, testView } from '../../../../testing/list';
import { KanbanBoardComponent } from './kanban-board.component';

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const BOARD: TestList = {
  views: [testView({
    kind: 'kanban',
    view_metadata: {
      state_field: 'status', wip_limits: { in_progress: 1 }, sum_field: 'amount', weighted_field: 'weighted', state_entered_field: 'entered_at',
      stalled_after_days: { open: 14, in_progress: 30 }, flag_field: 'pushes',
    },
  })],
  fields: [testField('name'), testChoice('status', ['open', 'in_progress', 'won']), testField('amount', 'currency'), testField('weighted', 'currency')],
  columns: [testColumn('name'), testColumn('status', 'choice')],
  rows: [
    { id: 'r1', name: 'Acme deal', status: 'open', amount: '100', amount_currency: 'SAR', weighted: 10, weighted_currency: 'SAR', entered_at: daysAgo(20), pushes: 2 },
    { id: 'r2', name: 'Beta deal', status: 'open', amount: 50, amount_currency: 'USD', entered_at: daysAgo(3), pushes: 0 },
    { id: 'r3', name: 'Gamma deal', status: 'in_progress', amount: 70, amount_currency: 'SAR', entered_at: daysAgo(20) },
    { id: 'r4', name: 'Delta deal', status: 'in_progress' },
    { id: 'r5', name: 'Old deal', status: 'waiting' },
  ],
};

describe('KanbanBoardComponent', () => {
  const entities = {
    listTransitions: vi.fn((..._args: unknown[]) => of({ items: [{ to_state: 'in_progress' }] }) as unknown),
    transition: vi.fn((..._args: unknown[]) => of({}) as unknown),
  };
  beforeEach(() => vi.clearAllMocks());

  function create(list: TestList = BOARD, canAdd = false) {
    const { asked, providers } = listProviders(list, entities);
    TestBed.configureTestingModule({ imports: [KanbanBoardComponent], providers });
    const query = openedList();
    const fixture = TestBed.createComponent(KanbanBoardComponent);
    fixture.componentRef.setInput('query', query);
    fixture.componentRef.setInput('canAdd', canAdd);
    fixture.detectChanges();
    const board = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;
    const column = (value: string) => board.columns().find(each => each.value === value)!;
    const card = (id: string) => board.records()!.find(record => record.id === id)!;
    return { fixture, board, el, asked, column, card };
  }

  it('has a column for every state in its order, and one for a state nobody uses any more', () => {
    const { board } = create();
    expect(board.columns().map(({ value, cards }) => [value, cards.map(each => each.record.id)])).toEqual([
      ['open', ['r1', 'r2']], ['in_progress', ['r3', 'r4']], ['won', []], ['waiting', ['r5']],
    ]);
  });

  it('adds up the amounts per currency, and says which cards stand still or were put off (D5-T2)', () => {
    const { board, column } = create();
    expect(column('open').total).toMatch(/100.* \+ .*50/);
    expect(column('open').weighted).toContain('10');
    expect(column('won').total).toBe('');
    expect(column('open').cards.map(({ stalledDays, flag }) => [stalledDays, flag])).toEqual([[20, 2], [null, null]]);
    // Twenty days are within what this state allows.
    expect(column('in_progress').cards[0].stalledDays).toBeNull();
    expect(['open', 'in_progress'].map(value => board.isOverWip(column(value)))).toEqual([false, true]);
  });

  it('asks where a card may go when it is picked up, and takes it only there', () => {
    const { board, column, card } = create();
    const drop = (value: string) => board.dropOn(column(value), new Event('drop'));
    board.lift(card('r1'));
    expect(entities.listTransitions).toHaveBeenCalledWith('deal', 'r1');
    expect(['in_progress', 'won'].map(value => board.isDropTarget(column(value)))).toEqual([true, false]);
    // negative: a state that was not offered is never asked for.
    drop('won');
    expect(entities.transition).not.toHaveBeenCalled();
    board.lift(card('r1'));
    drop('in_progress');
    expect(entities.transition).toHaveBeenCalledWith('deal', 'r1', { to_state: 'in_progress' });
  });

  it('shows a card where it was put, reads the list again, and puts it back when it was refused', () => {
    const { board, column, card, asked } = create();
    const before = asked.mock.calls.length;
    board.move(card('r1'), 'in_progress');
    TestBed.tick();
    expect(asked.mock.calls.length).toBe(before + 1);
    entities.transition.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden' })));
    board.move(card('r2'), 'won');
    expect(column('won').cards).toEqual([]);
    expect(board.refused()).toEqual({ text: 'words for the error', id: 'r2' });
  });

  // regression: a card moved by dragging only, so a keyboard could not move one.
  it('moves a card from its menu too', () => {
    const { fixture, el } = create();
    const menu = el.querySelector<HTMLElement>('[data-record-id="r1"] [data-testid="card-move"]')!;
    menu.click();
    fixture.detectChanges();
    el.querySelector<HTMLElement>('[data-record-id="r1"] [data-to="in_progress"]')!.click();
    expect(entities.transition).toHaveBeenCalledWith('deal', 'r1', { to_state: 'in_progress' });
  });

  it('adds a record in the state of its column', () => {
    const { board, el } = create(BOARD, true);
    const added: Record<string, string>[] = [];
    board.add.subscribe(values => added.push(values));
    el.querySelectorAll<HTMLElement>('[data-testid="board-add"]')[0].click();
    expect(added).toEqual([{ status: 'open' }]);
  });

  it('says when there are more cards than it draws, or no states to sort them by', () => {
    expect(create({ ...BOARD, total: 900 }).el.textContent).toContain('recordList.board.cut');
    TestBed.resetTestingModule();
    expect(create({ ...BOARD, views: [testView({ kind: 'kanban', view_metadata: {} })] }).el.textContent).toContain('recordList.board.unfinished');
  });
});
