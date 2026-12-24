import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ScreenService } from '@attome/base';
import { describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, openedList, testAnswer, testChoice, testColumn, testField, testView } from '../../../testing/list';
import { ListToolbarComponent } from './list-toolbar.component';

const LIST: TestList = {
  views: [
    testView({ id: 'all', name: 'All' }),
    testView({ id: 'board', name: 'Board', kind: 'kanban', is_default: false }),
    testView({ id: 'mine', name: 'Hot', scope: 'personal', is_mine: true, is_default: false }),
  ],
  fields: [testField('name'), testChoice('stage', ['open', 'won'])],
  columns: [testColumn('name'), testColumn('stage', 'choice')],
};

describe('ListToolbarComponent', () => {
  function create(list: TestList = LIST, phone = false) {
    TestBed.configureTestingModule({
      imports: [ListToolbarComponent],
      providers: [...listProviders(list).providers, { provide: ScreenService, useValue: { phone: signal(phone) } }],
    });
    const query = openedList();
    query.take(testAnswer(list));
    const fixture = TestBed.createComponent(ListToolbarComponent);
    fixture.componentRef.setInput('query', query);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const click = (selector: string) => { el.querySelector<HTMLElement>(selector)!.click(); fixture.detectChanges(); };
    const all = (selector: string, name: string) => [...el.querySelectorAll(selector)].map(each => each.getAttribute(name));
    return { fixture, query, el, click, all };
  }

  it('offers the views that draw records the same way, and the other ways beside them', () => {
    const { query, click, all } = create();
    expect(all('[data-view]', 'data-view')).toEqual(['all', 'mine']);
    expect(all('[data-way]', 'data-way')).toEqual(['list', 'split', 'kanban']);
    click('[data-way="kanban"]');
    expect(query.kind()).toBe('kanban');
    expect(all('[data-way][aria-pressed="true"]', 'data-way')).toEqual(['kanban']);
    click('[data-way="split"]');
    expect(query.asked().split).toBe(true);
    expect(all('[data-way][aria-pressed="true"]', 'data-way')).toEqual(['split']);
  });

  it('puts every way into the one menu on a phone, and the search behind its button', () => {
    const { el, click, all } = create(LIST, true);
    expect(all('[data-view]', 'data-view')).toEqual(['all', 'board', 'mine']);
    expect(el.querySelector('[data-way]')).toBeNull();
    expect(el.querySelector('[data-testid="list-search"]')).toBeNull();
    click('[aria-label="recordList.search"]');
    expect(el.querySelector('[data-testid="list-search"]')).not.toBeNull();
  });

  it('searches once somebody stops typing, and at once with Enter', () => {
    vi.useFakeTimers();
    try {
      const { query, el } = create();
      const box = el.querySelector<HTMLInputElement>('[data-testid="list-search"]')!;
      const type = (text: string) => { box.value = text; box.dispatchEvent(new Event('input')); };
      type('ac');
      type('acme');
      expect(query.asked().search).toBe('');
      vi.advanceTimersByTime(300);
      expect(query.asked().search).toBe('acme');
      type('beta');
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(query.asked().search).toBe('beta');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what the list is narrowed by, each with a cross', () => {
    const { fixture, query, el, click } = create();
    expect(el.querySelector('[data-testid="list-conditions"]')).toBeNull();
    query.narrow([{ field: 'stage', operator: 'eq', value: ['open'] }, { field: 'name', operator: 'is_null' }]);
    fixture.detectChanges();
    expect(el.querySelector('[data-field="stage"]')?.textContent).toContain('stage: Open');
    click('[data-field="stage"] .chip-remove');
    expect(query.conditions()).toEqual([{ field: 'name', operator: 'is_null' }]);
    click('[data-testid="filter-clear-all"]');
    expect(query.narrowed()).toBe(false);
  });

  it('picks columns without closing the menu', () => {
    const { query, el } = create();
    const items = [...el.querySelectorAll<HTMLElement>('[data-testid="column-picker"] ~ * [role="menuitemcheckbox"], [role="menuitemcheckbox"]')];
    const stage = items.find(item => item.textContent?.includes('stage'))!;
    expect(stage.getAttribute('aria-checked')).toBe('true');
    expect(stage.hasAttribute('data-keep-open')).toBe(true);
    stage.click();
    expect(query.shown().map(column => column.name)).toEqual(['name']);
  });

  // negative: a view other people use is not deleted from here.
  it('lets somebody share or delete only a view of their own', () => {
    const { query, el, fixture } = create();
    expect(el.querySelector('[data-testid="view-remove"]')).toBeNull();
    query.choose('mine');
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="view-remove"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="view-share"]')).not.toBeNull();
  });
});
