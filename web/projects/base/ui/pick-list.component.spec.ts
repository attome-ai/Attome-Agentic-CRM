import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, ScreenService, provideAttomeI18n } from '@attome/base';
import { describe, expect, it, vi } from 'vitest';

import { type PickChoice, PickListComponent } from './pick-list.component';

const some = (count: number): PickChoice[] => Array.from({ length: count }, (_, i) => ({ id: `t-${i}`, name: `Type ${i}` }));

describe('base-pick-list', () => {
  function open(items: PickChoice[], chosen: string | null = null, isPhone = false) {
    TestBed.configureTestingModule({ providers: [provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }, { provide: ScreenService, useValue: { phone: signal(isPhone) } }] });
    const fixture = TestBed.createComponent(PickListComponent);
    const picked = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);
    for (const [name, value] of Object.entries({ items, chosen, label: 'Record types' })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    /** Each entry with its lines; the style sheet puts them below each other. */
    const names = () => [...page.querySelectorAll('li')].map(one => [...one.querySelectorAll('button > *')].map(line => line.textContent!.trim()).join(' / ') || one.textContent!.trim());
    return { fixture, page, picked, names };
  }

  it('marks the one that is open, and says which was picked', () => {
    const { page, picked, names } = open([{ id: 'a', name: 'Account', count: '12', note: 'Goes into Company', problem: '1 problem' }, { id: 'b', name: 'Lead' }], 'a');
    expect(page.getAttribute('aria-label')).toBe('Record types');
    expect(names()[0]).toBe('Account 12 / Goes into Company / 1 problem');
    expect([...page.querySelectorAll('button')].map(one => one.getAttribute('aria-current'))).toEqual(['true', null]);
    page.querySelector<HTMLElement>('[data-object="b"]')!.click();
    expect(picked).toHaveBeenCalledWith('b');
    expect(page.querySelector('[type="search"]')).toBeNull();
  });

  it('searches a long list by name and note', () => {
    const { fixture, page, names } = open([...some(9), { id: 'z', name: 'Truck', note: 'Goes into Vehicle' }]);
    const search = page.querySelector<HTMLInputElement>('[type="search"]')!;
    const look = (words: string) => { search.value = words; search.dispatchEvent(new Event('input')); fixture.detectChanges(); return names(); };
    expect(look(' vehic')).toEqual(['Truck / Goes into Vehicle']);
    expect(look('type 3')).toEqual(['Type 3']);
    expect(look('zzz')).toHaveLength(1);
    expect(page.querySelector('button')).toBeNull();
  });

  it('is one field on a phone, which shows that nothing is open yet', () => {
    const { page, picked } = open([{ id: 'a', name: 'Account', count: '12' }, { id: 'b', name: 'Lead', problem: '1 problem' }], null, true);
    const select = page.querySelector('select')!;
    expect([...select.options].map(one => one.text)).toEqual(['', 'Account (12)', 'Lead – 1 problem']);
    expect(select.value).toBe('');
    select.value = 'b';
    select.dispatchEvent(new Event('change'));
    expect(picked).toHaveBeenCalledWith('b');
  });
});
