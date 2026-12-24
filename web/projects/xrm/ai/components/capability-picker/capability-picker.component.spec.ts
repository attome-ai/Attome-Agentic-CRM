import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { CapabilityPickerComponent } from './capability-picker.component';

const action = (id: string, risk: string) => ({ id, risk, description: '', cacheable: false });
const ACTIONS = [action('email.send', 'Consequential'), action('record.get', 'Read'), action('record.update', 'Reversible'), action('record.create', 'Reversible')];

async function open(inputs: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({ providers: pageProviders({}) });
  const page = await openInTest(CapabilityPickerComponent, { loaded: true, actions: ACTIONS, selected: ['record.get'], ...inputs });
  const next = vi.fn();
  page.fixture.componentInstance.selectionChange.subscribe(next);
  return { ...page, next, groups: () => [...page.page.querySelectorAll('[data-risk]')].map(one => one.getAttribute('data-risk')) };
}

describe('Choosing actions', () => {
  it('shows what only reads first and what cannot be undone last', async () => {
    const page = await open();
    expect(page.groups()).toEqual(['read', 'reversible', 'consequential']);
    expect(page.text('[data-risk="read"] summary')).toContain('aiActionPicker.chosen 1 1');
  });

  it('says what is ticked next, and changes nothing itself', async () => {
    const page = await open();
    await page.press('[data-pick="record.update"]');
    await page.press('[data-pick="record.get"]');
    expect(page.next.mock.calls).toEqual([[['record.get', 'record.update']], [[]]]);
  });

  it('finds one by its name or its id, and opens the group it is in', async () => {
    const page = await open();
    await page.type('[data-find]', 'record.up');
    expect(page.groups()).toEqual(['reversible']);
    expect(page.find<HTMLDetailsElement>('[data-risk]').open).toBe(true);
    expect(page.page.querySelectorAll('[data-pick]')).toHaveLength(1);
    await page.type('[data-find]', 'nothing like it');
    expect(page.has('[data-no-match]')).toBe(true);
  });

  it('marks what is beyond the limit, and nothing for a limit it does not know', async () => {
    const page = await open({ ceiling: 'read' });
    expect(page.page.querySelectorAll('[data-beyond]')).toHaveLength(2);
    await page.give({ ceiling: 'something new' });
    expect(page.has('[data-beyond]')).toBe(false);
  });

  it('never says "none" before the actions are there', async () => {
    const page = await open({ loaded: false, actions: [] });
    expect(page.has('[data-none]')).toBe(false);
    await page.give({ loaded: true });
    expect(page.has('[data-none]')).toBe(true);
  });
});
