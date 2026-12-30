import { TestBed } from '@angular/core/testing';
import { isObservable, Observable, of, Subject, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { openInTest } from '../../../testing/page';
import { recordProviders } from '../../../testing/record';
import { Customer360Component, sectionsFor } from './customer-360.component';

const refused = (): Observable<unknown> => throwError(() => ({ kind: 'not_found', status: 404, message: 'x' }));

/** What each record type answers: its records and how many there are; refused when not named. */
type Books = Record<string, { records: Record<string, unknown>[]; total?: number } | (() => Observable<unknown>)>;

async function open(books: Books, { entity = 'account', summary = { status: 'completed', result: { summary: 'Pays late.' } } as unknown, page = false } = {}) {
  const record = recordProviders({ entity, fields: [] }, {
    'post /api/v1/query/execute': body => {
      const found = books[(body as { entity: string }).entity];
      if (typeof found === 'function') return found();
      return found ? of({ data: { records: found.records, total: found.total ?? found.records.length }, metadata: {} }) : refused();
    },
    'post /api/v1/actions/record.summarize/invoke': () => (isObservable(summary) ? summary : of(summary)),
    [`/api/v1/model/entities/${entity}/record-page`]: () => (page ? of({ id: 'p360', name: 'x' }) : refused()),
  });
  TestBed.configureTestingModule({ providers: record.providers });
  const card = await openInTest(Customer360Component, { entity, recordId: 'a1' });
  return { ...card, sent: record.sent, parts: () => [...card.page.querySelectorAll('summary')].map(part => (part.textContent ?? '').replace(/\s+/g, ' ').trim()) };
}

describe('what goes on with a customer (G15-T1)', () => {
  it('says how many there are of each, and leaves out what is empty, missing here or not for this person', async () => {
    const card = await open({ opportunity: { records: [{ id: 'd1', name: 'Renewal 2027' }], total: 7 }, invoice: { records: [] }, contact: { records: [{ id: 'c1', full_name: 'Huda Salem' }] } });
    expect(card.parts()).toEqual(['customer360.sections.deals7', 'customer360.sections.contacts1']);
    expect(card.sent.map(([, body]) => body)).toContainEqual(expect.objectContaining({
      entity: 'opportunity', page_size: 5, include_total: true,
      filters: [
        { field: 'account_ref', op: 'eq', value: 'a1' },
        { field: 'stage', op: 'in', value: ['prospecting', 'qualification', 'proposal', 'negotiation'] },
      ],
    }));
  });

  it('leads to each record, and to the list of all when there are more', async () => {
    const card = await open({ opportunity: { records: [{ id: 'd1', name: 'Renewal 2027' }], total: 7 }, contact: { records: [{ id: 'c1', full_name: '' }] } });
    const links = [...card.page.querySelectorAll('li a')].map(link => [link.textContent?.trim(), decodeURIComponent(link.getAttribute('href') ?? '')]);
    expect(links[0]).toEqual(['Renewal 2027', '/xrm/entity/opportunity/form?id=d1']);
    expect(links[1][0]).toBe('customer360.all 7');
    expect(links[1][1]).toContain('/xrm/entity/opportunity/list?filters=[{"field":"account_ref","op":"eq","value":"a1"}');
    expect(links[2][0]).toBe('names.unnamed');
    expect(links).toHaveLength(3);
  });

  it('says so when nothing is open', async () => {
    expect((await open({})).page.textContent).toContain('customer360.none');
  });

  it('does not say that nothing is open when it could not ask', async () => {
    const answers = { down: true };
    const card = await open({ opportunity: () => (answers.down ? throwError(() => ({ kind: 'internal', status: 500, message: 'x' })) : refused()) });
    expect(card.page.textContent).not.toContain('customer360.none');
    answers.down = false;
    await card.press('[data-testid="try-again"]');
    expect(card.page.textContent).toContain('customer360.none');
  });

  it('gives the AI summary on request, and says when there is none', async () => {
    const card = await open({});
    expect(card.has('[data-summary]')).toBe(false);
    await card.press('.section-header button');
    expect(card.sent).toContainEqual(['/api/v1/actions/record.summarize/invoke', { args: { entity: 'account', record_id: 'a1' } }]);
    expect(card.text('[data-summary]')).toBe('Pays late.');
    TestBed.resetTestingModule();
    const without = await open({}, { summary: { status: 'proposed' } });
    await without.press('.section-header button');
    expect(without.text('[role="alert"]')).toBe('customer360.noSummary');
  });

  // regression: the summary of one customer stayed on the card of the next.
  it('forgets the summary at another customer, and drops an answer that comes too late', async () => {
    const answer = new Subject<unknown>();
    const card = await open({}, { summary: answer });
    await card.press('.section-header button');
    await card.give({ recordId: 'a2' });
    expect(card.find<HTMLButtonElement>('.section-header button').disabled).toBe(false);
    answer.next({ status: 'completed', result: { summary: 'Pays late.' } });
    answer.complete();
    await card.settle();
    expect(card.has('[data-summary]')).toBe(false);

    TestBed.resetTestingModule();
    const next = await open({});
    await next.press('.section-header button');
    expect(next.text('[data-summary]')).toBe('Pays late.');
    await next.give({ recordId: 'a2' });
    expect(next.has('[data-summary]')).toBe(false);
  });

  it('leads to the record page of its type, when there is one (D1-T2)', async () => {
    expect((await open({}, { page: true })).find('[data-record-page]').getAttribute('href')).toBe('/xrm/pages/p360?entity=account&record=a1');
    TestBed.resetTestingModule();
    expect((await open({}, { entity: 'contact' })).has('[data-record-page]')).toBe(false);
  });

  it('asks for a contact only what a contact has', () => {
    expect(sectionsFor('contact', 'c1').map(section => section.key)).toEqual(['tasks', 'assets']);
    expect(sectionsFor('account', 'a1').map(section => section.key)).toEqual(['deals', 'tasks', 'invoices', 'entitlements', 'assets', 'contacts']);
  });
});
