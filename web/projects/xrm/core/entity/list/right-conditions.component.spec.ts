import { TestBed } from '@angular/core/testing';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { testChoice, testField, testLink } from '../../../testing/list';
import { openInTest } from '../../../testing/page';
import { recordProviders } from '../../../testing/record';
import { RightConditionsComponent, type RightCondition } from './right-conditions.component';

const FIELDS = [
  testChoice('status', ['open', 'closed']), testField('priority', 'number'), testField('due', 'date'), testField('urgent', 'bool'),
  testField('city'), testLink('owner', 'user_account'),
];
const THEMSELF = { token: '$user', type: 'user_account', label: 'The person themself' };

async function open(conditions: RightCondition[] = [], inputs: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({ providers: recordProviders({ entity: 'ticket', name: 'Ticket', fields: FIELDS }).providers });
  const page = await openInTest(RightConditionsComponent, { entity: 'ticket', conditions, callers: [THEMSELF], ...inputs });
  const [added, removed]: [RightCondition[], number[]] = [[], []];
  page.fixture.componentInstance.added.subscribe(one => added.push(one));
  page.fixture.componentInstance.removed.subscribe(one => removed.push(one));
  /** Starts a condition on this field. */
  const about = async (field: string) => {
    if (!page.has('[data-testid="condition-field"]')) await page.press('[data-new-condition]');
    await page.choose('condition-field', field);
  };
  const offers = (select: string) => [...page.find<HTMLSelectElement>(select).options].filter(one => !one.disabled).map(one => one.value);
  return { ...page, added, removed, about, offers };
}

describe('xrm-right-conditions', () => {
  it('says each condition in words, and takes away the one that is pressed', async () => {
    const page = await open([{ field: 'status', compare: 'is', value: 'open' }, { field: 'owner', compare: 'is', value: '$user' }, { field: 'urgent', compare: 'is', value: true }]);
    expect([...page.page.querySelectorAll('[data-condition] .row-text')].map(one => one.textContent)).toEqual([
      'status rights.compare.is Open', 'owner rights.compare.is The person themself', 'urgent rights.compare.is ui.yes',
    ]);
    await page.press('[data-drop="1"]');
    expect(page.removed).toEqual([1]);
  });

  it('compares each kind of field only the ways that make sense for it', async () => {
    const page = await open();
    const ways = async (field: string) => { await page.about(field); return page.offers('[data-compare]'); };
    expect(await ways('status')).toEqual(['is', 'isNot']);
    expect(await ways('priority')).toEqual(['is', 'isNot', 'more', 'less', 'atLeast', 'atMost']);
    expect(await ways('urgent')).toEqual(['is']);
    expect(await ways('city')).toEqual(['is', 'isNot', 'oneOf']);
  });

  it('hands over numbers, answers and lists as what they are, not as what was typed', async () => {
    const page = await open();
    await page.about('priority');
    expect(page.find<HTMLButtonElement>('[data-add-condition]').disabled).toBe(true);
    await page.type('[data-compare]', 'atLeast', 'change');
    await page.type('[data-value]', '3');
    await page.press('[data-add-condition]');
    await page.about('urgent');
    await page.type('[data-value]', 'false', 'change');
    await page.press('[data-add-condition]');
    await page.about('city');
    await page.type('[data-compare]', 'oneOf', 'change');
    await page.type('[data-value]', 'Riyadh, Jeddah ,');
    await page.press('[data-add-condition]');
    expect(page.added).toEqual([
      { field: 'priority', compare: 'atLeast', value: 3 }, { field: 'urgent', compare: 'is', value: false }, { field: 'city', compare: 'oneOf', value: ['Riyadh', 'Jeddah'] },
    ]);
  });

  it('compares a person with whoever uses the right, or with a certain one', async () => {
    const page = await open();
    await page.about('owner');
    expect(page.offers('[data-who]')).toEqual(['', '$user']);
    await page.type('[data-who]', '$user', 'change');
    expect(page.has('xrm-record-picker')).toBe(false);
    expect(page.offers('[data-compare]')).toEqual(['is']);
    await page.press('[data-add-condition]');
    await page.type('[data-who]', '', 'change');
    page.part(RecordPickerComponent).value.set('u-4');
    await page.settle();
    await page.type('[data-compare]', 'isNot', 'change');
    await page.press('[data-add-condition]');
    expect(page.added).toEqual([{ field: 'owner', compare: 'is', value: '$user' }, { field: 'owner', compare: 'isNot', value: 'u-4' }]);
  });

  it('puts its form away once the list has the new one, and takes no more than there may be', async () => {
    const page = await open([], { most: 1 });
    await page.about('status');
    await page.type('[data-value]', 'open', 'change');
    await page.press('[data-add-condition]');
    expect(page.has('[data-add-condition]')).toBe(true);
    await page.give({ conditions: page.added });
    expect(page.has('[data-add-condition]')).toBe(false);
    expect(page.has('[data-new-condition]')).toBe(false);
  });
});
