import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { ChoicePillComponent } from './choice-pill.component';

const open = (inputs: Record<string, unknown>) => {
  TestBed.configureTestingModule({ providers: pageProviders({}) });
  return openInTest(ChoicePillComponent, inputs);
};

describe('xrm-choice-pill', () => {
  it('is plain text as long as nobody gave the value a look', async () => {
    const pill = await open({ value: 'in_transit', label: 'On its way' });
    expect(pill.page.textContent?.trim()).toBe('On its way');
    expect(pill.has('.chip')).toBe(false);
    await pill.give({ label: null });
    expect(pill.page.textContent?.trim()).toBe('in_transit');
  });

  it('never tells by its colour alone: a dot stands in for a missing icon', async () => {
    const pill = await open({ value: 'late', label: 'Late', style: { color: '#dc2626' } });
    expect(pill.text('.word')).toBe('Late');
    expect(pill.has('.dot')).toBe(true);
    await pill.give({ style: { color: '#dc2626', icon: 'las la-clock' } });
    expect(pill.has('i.las.la-clock[aria-hidden="true"]')).toBe(true);
    expect(pill.has('.dot')).toBe(false);
  });
});
