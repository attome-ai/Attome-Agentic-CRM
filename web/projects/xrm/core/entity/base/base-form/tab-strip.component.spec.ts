import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ScreenService } from '@attome/base';
import { describe, expect, it } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { TabStripComponent } from './tab-strip.component';

const TABS = ['details', 'lines', 'activities', 'communications', 'documents', 'notes', 'history'].map(id => ({ id, label: id, icon: 'las la-list' }));

describe('a record\'s tabs', () => {
  function draw(tabs = TABS, active = 'details', phone = false) {
    TestBed.configureTestingModule({
      imports: [TabStripComponent],
      providers: [...pageProviders({}), { provide: ScreenService, useValue: { phone: signal(phone) } }],
    });
    const fixture = TestBed.createComponent(TabStripComponent);
    fixture.componentRef.setInput('tabs', tabs);
    fixture.componentRef.setInput('active', active);
    const chosen: string[] = [];
    fixture.componentInstance.chosen.subscribe(id => chosen.push(id));
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const shown = () => [...el.querySelectorAll('[role=tab]')].map(tab => tab.id.replace('entity-tab-', ''));
    const more = () => [...el.querySelectorAll('[data-tab]')].map(item => item.getAttribute('data-tab'));
    return { fixture, el, chosen, shown, more };
  }

  it('shows five side by side and the rest under More', () => {
    const { shown, more } = draw();
    expect(shown()).toEqual(['details', 'lines', 'activities', 'communications', 'documents']);
    expect(more()).toEqual(['notes', 'history']);
  });

  it('shows three on a phone', () => {
    expect(draw(TABS, 'details', true).shown()).toEqual(['details', 'lines', 'activities']);
  });

  it('does not hide a single tab under More', () => {
    const { shown, more } = draw(TABS.slice(0, 6));
    expect(shown().length).toBe(6);
    expect(more()).toEqual([]);
  });

  it('keeps one chosen from More beside the others while it is open', () => {
    const { el, shown, more } = draw(TABS, 'history');
    expect(shown().at(-1)).toBe('history');
    expect(more()).toEqual(['notes']);
    expect(el.querySelector('#entity-tab-history')?.getAttribute('aria-selected')).toBe('true');
  });

  it('is not drawn for a single tab', () => {
    expect(draw(TABS.slice(0, 1)).el.hidden).toBe(true);
  });

  it('moves with the arrow keys, Home and End', () => {
    const { el, chosen } = draw();
    const press = (key: string) => el.querySelector('[role=tab][tabindex="0"]')!.dispatchEvent(new KeyboardEvent('keydown', { key }));
    press('ArrowRight');
    press('ArrowLeft');
    press('End');
    press('a');
    expect(chosen).toEqual(['lines', 'documents', 'documents']);
  });

  it('marks the first tab while something is not saved', () => {
    const { fixture, el } = draw(TABS, 'lines');
    expect(el.querySelector('[data-testid="unsaved-dot"]')).toBeNull();
    fixture.componentRef.setInput('unsaved', true);
    fixture.detectChanges();
    expect(el.querySelector('#entity-tab-details [data-testid="unsaved-dot"]')).not.toBeNull();
  });
});
