import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { XRM_FIELD_POLICY } from '@attome/xrm/core/entity/kit';
import { describe, expect, it, vi } from 'vitest';
import { testField } from '../../../../testing/list';
import { openInTest } from '../../../../testing/page';
import { recordProviders } from '../../../../testing/record';
import { RecordFactsComponent } from './record-facts.component';

const FIELDS: FieldSchema[] = [
  testField('payment_terms', 'text', { display_name: 'Payment terms' }), testField('reference', 'text', { display_name: 'Reference' }),
  testField('internal_note', 'text', { display_name: 'Internal note' }), testField('is_primary', 'bool', { display_name: 'Primary' }),
  testField('paid_total', 'currency', { display_name: 'Paid', is_read_only: true }),
];

async function draw(record: Record<string, unknown>, { reading = true, hidden = [] as string[], folded = false } = {}) {
  const edit = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      ...recordProviders({ entity: 'quote', fields: FIELDS }).providers,
      {
        provide: XRM_FIELD_POLICY,
        useValue: { lock: (name: string) => (hidden.includes(name) ? { effect: 'hidden', ruleName: null } : null), record: () => record, reading: () => reading, edit },
      },
    ],
  });
  const card = await openInTest(RecordFactsComponent, { heading: 'Terms', fields: FIELDS, folded });
  return { ...card, edit, names: () => [...card.page.querySelectorAll('dt')].map(name => name.textContent?.trim()) };
}

describe('some of a record\'s fields as a card', () => {
  it('names what is filled in, in the given order, and leaves out what is empty or not for this person', async () => {
    const card = await draw({ payment_terms: '30 days', reference: '', internal_note: 'Ask Sara first', is_primary: false }, { hidden: ['internal_note'] });
    expect(card.text('h2')).toBe('Terms');
    expect(card.names()).toEqual(['Payment terms', 'Primary']);
    expect(card.text('dd')).toBe('30 days');
  });

  it('is not there when nothing is filled in', async () => {
    expect((await draw({ reference: ' ' })).page.textContent?.trim()).toBe('');
  });

  it('gives a long text the whole width, and a short one its place beside the name', async () => {
    const wide = (card: Awaited<ReturnType<typeof draw>>) => [...card.page.querySelectorAll('dd')].map(value => value.classList.contains('wide'));
    expect(wide(await draw({ payment_terms: '30 days', internal_note: 'Short' }))).toEqual([false, false]);
    TestBed.resetTestingModule();
    expect(wide(await draw({ payment_terms: '30 days', internal_note: 'Ask Sara first.\nThen call the site.' }))).toEqual([false, true]);
  });

  it('starts a change with the first field a person fills in, and offers none where there is none', async () => {
    const totals = await draw({ paid_total: '10' });
    expect(totals.names()).toEqual(['Paid']);
    expect(totals.has('[data-testid="facts-edit"]')).toBe(false);
    TestBed.resetTestingModule();
    const card = await draw({ reference: 'PO 7', paid_total: '10' });
    expect(card.find('[data-testid="facts-edit"]').getAttribute('aria-label')).toBe('fieldInput.editNamed Terms');
    await card.press('[data-testid="facts-edit"]');
    expect(card.edit).toHaveBeenCalledWith('reference');
  });

  it('offers no change to somebody who may only read', async () => {
    expect((await draw({ reference: 'PO 7' }, { reading: false })).has('[data-testid="facts-edit"]')).toBe(false);
  });

  it('says folded what is in it', async () => {
    const card = await draw({ payment_terms: '30 days', reference: 'PO 7' }, { folded: true });
    expect(card.find<HTMLDetailsElement>('details').open).toBe(false);
    expect(card.text('summary')).toBe('Terms Payment terms and Reference');
    expect(card.has('[data-testid="facts-edit"]')).toBe(false);
  });
});
