import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { answerOf, barsOf } from './answer';
import { AnswerComponent } from './answer.component';

const ID = '01900000-0000-7000-8000-0000000000a1';
const OTHER = '01900000-0000-7000-8000-0000000000a2';
const column = (name: string, display_name = name, data_type = 'text', lookup_target_entity: string | null = null) =>
  ({ name, display_name, data_type, is_visible: true, lookup_target_entity });
const query = (columns: unknown[], records: unknown[], entity_logical_name: string | null = null) =>
  JSON.stringify({ data: { columns, records }, metadata: { query_id: 'q', entity_logical_name } });
const DEAL = {
  entity_name: 'opportunity', name: 'Opportunity', plural_name: 'Opportunities',
  fields: [
    { name: 'name', display_name: 'Deal', field_type: 'text', options: null },
    { name: 'stage', display_name: 'Stage', field_type: 'choice', options: { choices: ['won'], option_labels: { won: 'Deal won' } } },
    { name: 'close_date', display_name: 'Closes on', field_type: 'date', options: null },
  ],
};

async function draw(content: string, calls: unknown[] = []) {
  const answer = answerOf(content);
  if (!answer) throw new Error('nothing to draw');
  TestBed.configureTestingModule({ providers: pageProviders({ get: () => of(DEAL) }) });
  return openInTest(AnswerComponent, { answer, calls });
}

describe('what an action handed back (N1-T3)', () => {
  it('reads rows, a record and records that were found, and nothing else', () => {
    expect(answerOf(query([column('stage'), { ...column('secret'), is_visible: false }, column('id')], [{ stage: 'won' }], 'opportunity'))).toEqual({
      kind: 'rows', entity: 'opportunity', columns: [{ name: 'stage', label: 'stage', type: 'text', target: null }], rows: [{ stage: 'won' }],
    });
    expect(answerOf(JSON.stringify({ status: 'rows', more: false, rows: [{ id: ID, city: 'Riyadh', __x: 1 }] }))).toMatchObject({
      kind: 'rows', entity: null, columns: [{ name: 'city' }],
    });
    expect(answerOf(JSON.stringify({ id: 'r1', entity_id: 'e', row_version: 1, data: { name: 'Ada' } }))).toMatchObject({ kind: 'record', id: 'r1', row: { name: 'Ada' } });
    expect(answerOf(JSON.stringify({ items: [{ entity_logicalname: 'account', record_id: ID, title: 'Acme' }, { title: 'an article' }] }))).toEqual({
      kind: 'found', records: [{ entity: 'account', id: ID, title: 'Acme', note: '' }],
    });
    for (const other of ['not json', '[1,2]', '{"answer":"text"}', '{"rows":[]}']) expect(answerOf(other), other).toBeNull();
  });

  it('draws bars for one name and one amount each, and for nothing else', () => {
    const [name, count, city] = ['name', 'count', 'city'].map(one => ({ name: one, label: '', type: '', target: null }));
    expect(barsOf([name, count], [{ count: 4 }, { count: 2 }])).toEqual([100, 50]);
    expect(barsOf([name, count], [{ count: 0 }, { count: 0 }])).toEqual([0, 0]);
    expect(barsOf([name, count], [{ count: 4 }])).toBeNull();
    expect(barsOf([name, count], [{ count: 4 }, { count: -2 }])).toBeNull();
    expect(barsOf([name, city], [{ city: 'Riyadh' }, { city: 'Jeddah' }])).toBeNull();
    expect(barsOf([name, count, city], [{ count: 4 }, { count: 2 }])).toBeNull();
  });

  it('writes the values of a table the way a list does, and leads to the records', async () => {
    const page = await draw(query(
      [column('name'), column('stage'), column('close_date', 'close date', 'date'), column('account_ref', 'Customer', 'lookup', 'account'), column('amount', 'Amount', 'currency')],
      [{ id: ID, name: 'Big deal', stage: 'won', close_date: '2026-12-31', account_ref: OTHER, amount: '1200.5', currency: 'SAR' }], 'opportunity'));
    const table = page.find('[data-testid="answer-rows"]');
    expect([...table.querySelectorAll('th')].map(one => one.textContent?.trim())).toEqual(['Deal', 'Stage', 'Closes on', 'Customer', 'Amount']);
    const [row] = page.rows('answer-rows');
    for (const said of ['Big deal', 'Deal won', '31 Dec 2026', `name of ${OTHER}`, 'SAR', '1,200.50']) expect(row).toContain(said);
    expect([...table.querySelectorAll('a')].map(one => one.getAttribute('href'))).toEqual([
      `/xrm/entity/opportunity/form?id=${ID}`, `/xrm/entity/account/form?id=${OTHER}`,
    ]);
  });

  it('says so when nothing was found, and shows two columns as bars', async () => {
    const page = await draw(query([column('name')], []));
    expect(page.text('base-data-table')).toContain('aiChat.answer.noRows');
    await page.give({ answer: answerOf(query([column('stage'), column('count', 'Deals', 'number')], [{ stage: 'won', count: 4 }, { stage: 'lost', count: 2 }])) });
    expect([...page.page.querySelectorAll('[data-testid="answer-bars"] li')].map(one => one.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['won4', 'lost2']);
    expect(page.has('base-data-table')).toBe(false);
  });

  it('names a record and its fields when the action that read it says of which type it is', async () => {
    const record = JSON.stringify({
      id: ID, entity_id: 'e', row_version: 3, lookups: { account_ref: { name: 'Acme' } },
      data: { name: 'Big deal', stage: 'won', account_ref: OTHER, notes: null, close_date: '2026-12-31' },
    });
    const page = await draw(record, [{ arguments: { entity: 'account', record_id: OTHER } }, { arguments: { entity: 'opportunity', record_id: ID } }]);
    expect(page.find('h3 a').getAttribute('href')).toBe(`/xrm/entity/opportunity/form?id=${ID}`);
    const facts = [...page.page.querySelectorAll('dt')].map((one, at) => `${one.textContent}: ${page.page.querySelectorAll('dd')[at].textContent}`);
    expect(facts).toEqual(['Deal: Big deal', 'Stage: Deal won', 'Account ref: Acme', 'Closes on: 31 Dec 2026']);

    await page.give({ calls: [] });
    expect(page.has('h3')).toBe(false);
    expect(page.text('dl')).toContain('NameBig deal');
  });

  it('lists five of the records that were found, and says how many more there are', async () => {
    const items = Array.from({ length: 7 }, (_, at) => ({ entity_logicalname: 'account', record_id: `${ID.slice(0, -1)}${at}`, title: at ? `Company ${at}` : '', subtitle: at === 1 ? 'Riyadh' : null }));
    const page = await draw(JSON.stringify({ items }));
    const rows = [...page.page.querySelectorAll('[data-testid="answer-found"] li')].map(one => one.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain(`name of ${ID.slice(0, -1)}0`);
    expect(rows[1]).toBe('Company 1account · Riyadh');
    expect(page.text('.hint')).toBe('ui.more 2');
  });

  it('draws what came in as text, never as markup', async () => {
    const page = await draw(query([column('name')], [{ name: '<img src=x onerror=alert(1)>' }]));
    expect(page.has('img')).toBe(false);
    expect(page.text('td')).toContain('<img');
  });
});
