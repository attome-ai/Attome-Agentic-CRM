import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, provideAttomeI18n } from '@attome/base';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ComboComponent, type ComboOption } from './combo.component';

const FRUIT: ComboOption[] = [{ value: 'a', label: 'Apple', note: 'red' }, { value: 'b', label: 'Banana', note: 'yellow' }, { value: 'c', label: 'Cherry', note: 'red' }];

describe('base-combo', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }] }));

  function open(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(ComboComponent);
    for (const [name, value] of Object.entries({ options: FRUIT, ...inputs })) fixture.componentRef.setInput(name, value);
    const [value, chosen, searched] = [vi.fn(), vi.fn(), vi.fn()];
    fixture.componentInstance.value.subscribe(value);
    fixture.componentInstance.chosen.subscribe(chosen);
    fixture.componentInstance.searched.subscribe(searched);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const field = page.querySelector('input')!;
    const send = (event: Event) => { field.dispatchEvent(event); fixture.detectChanges(); return event; };
    return {
      fixture, page, field, value, chosen, searched,
      type: (text: string) => { field.value = text; send(new Event('input')); },
      key: (key: string) => send(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
      leave: () => send(new Event('blur')),
      offers: () => [...page.querySelectorAll('[role="option"]')].map(one => one.getAttribute('data-value')),
      marked: () => page.querySelector('[aria-selected="true"]')?.getAttribute('data-value') ?? null,
    };
  }

  it('says that the choices could not be fetched, not that there are none, and tries again', () => {
    const { fixture, page, field } = open({ options: [], failed: true });
    const retry = vi.fn();
    fixture.componentInstance.retry.subscribe(retry);
    expect(page.querySelector('[data-testid="choices-failed"]')?.getAttribute('role')).toBe('alert');
    field.click();
    fixture.detectChanges();
    expect(page.querySelector('.combo-none')?.textContent).toBe('The choices could not be loaded.');
    page.querySelector<HTMLButtonElement>('[data-testid="choices-failed"] button')!.click();
    expect(retry).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('loading', true);
    fixture.detectChanges();
    expect(page.querySelector('[data-testid="choices-failed"]')).toBeNull();
  });

  it('narrows what it offers by name and note, and the keyboard chooses', () => {
    const { type, key, offers, marked, value, chosen, field } = open();
    type('RED');
    expect(offers()).toEqual(['a', 'c']);
    key('ArrowDown');
    expect([marked(), field.getAttribute('aria-activedescendant')]).toEqual(['c', expect.stringMatching(/-1$/)]);
    key('Enter');
    expect([value.mock.lastCall, chosen.mock.lastCall]).toEqual([['c'], [FRUIT[2]]]);
    expect([field.value, field.getAttribute('aria-expanded')]).toEqual(['Cherry', 'false']);
  });

  it('forgets what was typed when nothing was chosen, and Escape closes only the list', () => {
    const { type, key, leave, field, value } = open({ value: 'b' });
    type('zzz');
    leave();
    expect(field.value).toBe('Banana');
    key('ArrowDown');
    expect(key('Escape').defaultPrevented).toBe(true);
    // With its list closed the key is for whatever is around it.
    expect(key('Escape').defaultPrevented).toBe(false);
    expect(value).not.toHaveBeenCalled();
  });

  it('can be emptied unless something has to be chosen', () => {
    const { page, value } = open({ value: 'b' });
    page.querySelector<HTMLElement>('.combo-clear')!.click();
    expect(value).toHaveBeenCalledExactlyOnceWith(null);
    expect(open({ value: 'b', required: true }).page.querySelector('.combo-clear')).toBeNull();
  });

  it('asks whoever listens for its choices, and shows a value they do not hold by its words', () => {
    const { type, searched, offers, field } = open({ remote: true, value: 'z', text: 'Zucchini' });
    expect(field.value).toBe('Zucchini');
    type('ban');
    expect(searched.mock.calls).toEqual([[''], ['ban']]);
    // The server narrows, not the list.
    expect(offers()).toHaveLength(3);
  });

  it('draws a hundred of many, and says that there are more', () => {
    const { type, page, offers } = open({ options: Array.from({ length: 140 }, (_, i) => ({ value: `${i}`, label: `No. ${i}` })) });
    type('no');
    expect([offers().length, !!page.querySelector('[data-more]')]).toEqual([100, true]);
    type('13');
    expect([offers().length, !!page.querySelector('[data-more]')]).toEqual([12, false]);
  });

  describe('that takes what is typed', () => {
    it('counts it on leaving, and takes a choice that is called so', () => {
      const { type, leave, value, field } = open({ free: true });
      type(' order.total ');
      leave();
      expect([value.mock.lastCall, field.value]).toEqual([['order.total'], 'order.total']);
      type('banana');
      leave();
      expect(value).toHaveBeenLastCalledWith('b');
      type('');
      leave();
      expect(value).toHaveBeenLastCalledWith(null);
    });

    // regression: Enter took the first choice instead of what was typed.
    it('gives on Enter what was typed, not a choice that only has it in its note', () => {
      const { type, key, marked, value } = open({ free: true });
      type('red');
      expect(marked()).toBeNull();
      key('Enter');
      expect(value).toHaveBeenLastCalledWith('red');
      type('app');
      key('Enter');
      expect(value).toHaveBeenLastCalledWith('a');
    });
  });

  it('that adds to something else is empty again after each choice', () => {
    const { type, key, leave, value, chosen, field } = open({ adds: true, free: true });
    type('cher');
    key('Enter');
    expect([chosen.mock.lastCall, field.value]).toEqual([[FRUIT[2]], '']);
    type('Fig');
    leave();
    expect(chosen).toHaveBeenLastCalledWith({ value: 'Fig', label: 'Fig' });
    leave();
    expect([chosen.mock.calls.length, value.mock.calls.length]).toEqual([2, 0]);
  });
});
