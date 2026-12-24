import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { pageProviders } from '../testing/page-providers';
import { OrderedChoiceComponent } from './ordered-choice.component';

describe('things chosen in an order', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [OrderedChoiceComponent], providers: pageProviders({}) }));

  function render(chosen: string[]) {
    const fixture = TestBed.createComponent(OrderedChoiceComponent);
    const set = fixture.componentRef.setInput.bind(fixture.componentRef);
    set('label', 'Columns');
    set('adding', 'Add a field');
    set('testId', 'field');
    set('usual', 'Shows Name.');
    set('options', [{ value: 'name', label: 'Name' }, { value: 'stage', label: 'Stage' }, { value: 'amount', label: 'Worth' }]);
    set('chosen', chosen);
    fixture.detectChanges();
    const changes: string[][] = [];
    fixture.componentInstance.changed.subscribe(change => changes.push(change));
    const root: HTMLElement = fixture.nativeElement;
    const press = (one: string, what: string) => root.querySelector<HTMLButtonElement>(`[data-chosen="${one}"] [${what}]`)!.click();
    return { fixture, root, changes, press };
  }

  it('says what shows until something is chosen', () => {
    const { root } = render([]);
    expect(root.textContent).toContain('Shows Name.');
    expect(root.getAttribute('aria-label')).toBe('Columns');
  });

  it('moves one up or down, and takes one out', () => {
    const { root, changes, press } = render(['amount', 'name', 'gone']);
    expect([...root.querySelectorAll('li > span')].map(one => one.textContent)).toEqual(['Worth', 'Name', 'gone']);
    press('name', 'data-up');
    press('amount', 'data-down');
    press('gone', 'data-take-out');
    expect(changes).toEqual([['name', 'amount', 'gone'], ['name', 'amount', 'gone'], ['amount', 'name']]);
    expect(root.querySelector<HTMLButtonElement>('[data-chosen="amount"] [data-up]')!.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-chosen="gone"] [data-down]')!.disabled).toBe(true);
  });

  it('adds what is not chosen yet', async () => {
    const { fixture, root, changes } = render(['name']);
    root.querySelector<HTMLInputElement>('[data-testid="field"]')!.click();
    await fixture.whenStable();
    const offered = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(offered.map(one => one.textContent?.trim())).toEqual(['Stage', 'Worth']);
    offered[1].click();
    expect(changes).toEqual([['name', 'amount']]);
  });
});
