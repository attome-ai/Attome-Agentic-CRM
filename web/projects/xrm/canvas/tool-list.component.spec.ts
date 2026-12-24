import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type Tool, ToolListComponent } from './tool-list.component';

const tool = (key: string, more: Partial<Tool> = {}): Tool => ({ key, label: `The ${key}`, icon: 'las la-font', make: () => ({ id: key, type: key }), ...more });

describe('ToolListComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [ToolListComponent], providers: [{ provide: LangService, useValue: { translate: (key: string, args?: object) => [key, ...Object.values(args ?? {})].join(' ') } }] });
  });

  function render(tools: Tool[], more: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(ToolListComponent);
    for (const [name, value] of Object.entries({ tools, ...more })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return { fixture, root, keys: () => [...root.querySelectorAll('[data-add]')].map(one => one.getAttribute('data-add')) };
  }

  it('puts a part where the canvas takes it, and says when it goes nowhere', () => {
    const insert = vi.fn(() => false);
    const { fixture, root } = render([tool('text', { note: 'A few words' })], { canvas: { insert }, refusal: 'Add a page first' });
    expect(root.querySelector('small')?.textContent).toBe('A few words');
    root.querySelector<HTMLButtonElement>('[data-add="text"]')!.click();
    fixture.detectChanges();
    expect(insert).toHaveBeenCalledWith({ id: 'text', type: 'text' });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Add a page first');
  });

  it('shows what looks different by its picture, with the note at hand', () => {
    const { root } = render([tool('bars', { picture: { solid: 'M0 0h4v4H0z', line: 'M0 0l4 4' }, note: 'Compares groups' })], { tiles: true });
    const button = root.querySelector('[data-add="bars"]')!;
    expect([...button.querySelectorAll('path')].map(path => path.getAttribute('d'))).toEqual(['M0 0h4v4H0z', 'M0 0l4 4']);
    expect(button.querySelector('i')).toBeNull();
    expect(button.getAttribute('title')).toBe('Compares groups');
  });

  it('finds a tool among many by its name or its note', () => {
    const { fixture, root, keys } = render([...Array.from({ length: 12 }, (_, n) => tool(`t${n}`)), tool('map', { note: 'Where they are' })]);
    const box = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    const search = (text: string) => { box.value = text; box.dispatchEvent(new Event('input')); fixture.detectChanges(); };
    search('WHERE');
    expect(keys()).toEqual(['map']);
    search('nothing like it');
    expect(root.textContent).toContain('ui.nothingFound');
  });
});
