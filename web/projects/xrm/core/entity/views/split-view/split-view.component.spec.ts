import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, openedList, testColumn, testField, testLink } from '../../../../testing/list';
import { SplitViewComponent, nextIndex } from './split-view.component';

describe('split view (A13-T3)', () => {
  it('moves with the arrow keys inside the list', () => {
    const at = (index: number, key: string, count = 3) => nextIndex(index, key, count);
    expect([at(0, 'ArrowDown'), at(2, 'ArrowDown'), at(0, 'ArrowUp'), at(1, 'End'), at(2, 'Home'), at(1, 'a'), at(0, 'ArrowDown', 0)])
      .toEqual([1, 2, 0, 2, 0, 1, -1]);
  });

  function create(list: Partial<TestList> = {}) {
    const rows = [{ id: 'r1', name: 'Alpha', account_ref: 'a1' }, { id: 'r2', name: 'Beta', account_ref: null }, { id: 'r3', name: '', account_ref: 'a3' }];
    const get = vi.fn((_entity: string, id: string) => of({ id, data: { ...rows.find(row => row.id === id), note: `Note of ${id}`, empty: '' } }));
    const { asked, providers } = listProviders({
      fields: [testField('name'), testLink('account_ref', 'account'), testField('note', 'text', { display_name: 'Note' }), testField('empty', 'text', { display_name: 'Empty' })],
      columns: [testColumn('name'), testColumn('account_ref', 'lookup')], rows, ...list,
    }, { get });
    TestBed.configureTestingModule({ imports: [SplitViewComponent], providers });
    const query = openedList();
    const fixture = TestBed.createComponent(SplitViewComponent);
    fixture.componentRef.setInput('query', query);
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const press = (key: string) => {
      el.querySelector('[data-testid="split-list"] button[tabindex="0"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      fixture.detectChanges();
      fixture.detectChanges();
    };
    return { fixture, view: fixture.componentInstance, query, el, get, asked, press, record: () => el.querySelector('[data-testid="split-record"]')?.textContent ?? '' };
  }

  it('shows the first record, with what the list does not carry and without what is empty', () => {
    const { record, get } = create();
    expect(get).toHaveBeenCalledWith('deal', 'r1');
    expect(record()).toContain('Alpha');
    expect(record()).toContain('Note of r1');
    expect(record()).not.toContain('Empty');
  });

  it('goes from one to the next with the keyboard, and opens with Enter', () => {
    const { press, record, el } = create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    press('ArrowDown');
    expect(record()).toContain('Beta');
    expect(el.querySelector('[aria-current="true"]')?.getAttribute('data-record-id')).toBe('r2');
    press('End');
    expect(record()).toContain('names.unnamed');
    press('Enter');
    expect(navigate).toHaveBeenCalledWith(['/xrm', 'entity', 'deal', 'form'], { queryParams: { id: 'r3' } });
    expect(el.querySelector('[data-testid="split-open"]')?.getAttribute('href')).toBe('/xrm/entity/deal/form?id=r3');
  });

  it('stays with the chosen record when the list is read again', () => {
    const { view, query, press, fixture } = create();
    press('ArrowDown');
    query.again();
    fixture.detectChanges();
    expect(view.selected()?.id).toBe('r2');
  });

  it('says that nothing is there', () => {
    expect(create({ rows: [] }).el.querySelector('[data-testid="split-empty"]')).not.toBeNull();
  });
});
