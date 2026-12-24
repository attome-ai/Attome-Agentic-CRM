import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { listProviders, openedList, testChoice, testField, testView } from '../../../testing/list';
import { ConditionsComponent } from './conditions.component';
import { FilterPanelComponent } from './filter-panel.component';
import type { ListQuery } from './list-query';

describe('FilterPanelComponent', () => {
  let query: ListQuery;
  let panel: FilterPanelComponent;
  let el: HTMLElement;
  let show: () => void;
  let add: (field: string) => void;
  let closed = 0;

  beforeEach(() => {
    closed = 0;
    TestBed.configureTestingModule({
      imports: [FilterPanelComponent],
      providers: listProviders({
        views: [testView({ view_metadata: { filters: [{ field: 'stage', op: 'eq', value: 'open' }] } })],
        fields: [testField('name'), testChoice('stage', ['open', 'won']), testField('amount', 'currency'), testField('done', 'bool'), testField('scan', 'file')],
      }).providers,
    });
    query = openedList();
    const fixture = TestBed.createComponent(FilterPanelComponent);
    panel = fixture.componentInstance;
    panel.closed.subscribe(() => closed++);
    fixture.componentRef.setInput('query', query);
    fixture.componentRef.setInput('open', true);
    show = () => fixture.detectChanges();
    show();
    el = fixture.nativeElement as HTMLElement;
    add = field => {
      (fixture.debugElement.query(By.directive(ConditionsComponent)).componentInstance as ConditionsComponent).add({ value: field, label: field });
      show();
    };
  });

  const at = <T extends HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const type = (selector: string, value: string) => {
    const box = at<HTMLInputElement>(selector);
    box.value = value;
    box.dispatchEvent(new Event('input'));
    show();
  };

  it('starts from what the list is narrowed by now', () => {
    expect(el.querySelectorAll('[data-testid="filter-condition"]').length).toBe(1);
    expect([...el.querySelectorAll<HTMLInputElement>('[data-field="stage"] [type="checkbox"]')].map(box => box.checked)).toEqual([true, false]);
  });

  it('compares each kind of field in its own way, and leaves out what is not filled in', () => {
    add('name');
    add('amount');
    add('done');
    expect(at<HTMLSelectElement>('[data-field="name"] [data-operator]').value).toBe('contains');
    expect(at<HTMLInputElement>('[data-field="amount"] [data-value]').type).toBe('number');
    const compare = at<HTMLSelectElement>('[data-field="amount"] [data-operator]');
    compare.value = 'between';
    compare.dispatchEvent(new Event('change'));
    show();
    type('[data-field="amount"] [data-value]', '10');
    type('[data-field="amount"] [data-value-to]', '20');
    at('[data-field="done"] .seg button').click();
    panel.apply();
    expect(query.conditions()).toEqual([
      { field: 'stage', operator: 'eq', value: ['open'] },
      { field: 'amount', operator: 'between', value: '10', valueTo: '20' },
      { field: 'done', operator: 'eq', value: true },
    ]);
    expect(closed).toBe(1);
  });

  it('takes a condition out, and everything', () => {
    at('[data-field="stage"] [data-remove]').click();
    show();
    expect(el.querySelector('[data-testid="filter-condition"]')).toBeNull();
    panel.clear();
    expect(query.filters()).toEqual([]);
    expect(closed).toBe(1);
  });
});
