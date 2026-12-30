import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { PagerComponent, PickListComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { NEVER, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testChoice } from '../testing/list';
import { openInTest } from '../testing/page';
import { pageProviders } from '../testing/page-providers';
import { SearchPageComponent, inType } from './search-page.component';
import type { SearchAnswer, SearchHit } from './services/search-page.service';

const hit = (entity: string, id: string, title: string | null, more: Partial<SearchHit> = {}): SearchHit =>
  ({ entity_logicalname: entity, record_id: id, title, subtitle: null, score: 1, matched_legs: ['R3.lexical'], explain: null, page: null, ...more });
const counts = (...entities: [string, number][]) => ({ entity: entities.map(([value, count]) => ({ value, count })), owner: [], modified_month: [] });
const FOUND = {
  items: [hit('account', 'a1', 'Al-Faisal Trading', { subtitle: 'Riyadh' }), hit('contact', 'c1', 'Sara Al-Faisal'), hit('account', 'a2', null)],
  total: { kind: 'exact', value: 8 }, page: 1, page_size: 50, has_more: false, route: 'hybrid', degraded: [], limited: false, facets: counts(['account', 7], ['contact', 1]),
} as unknown as SearchAnswer;

describe('the search page', () => {
  beforeEach(() => localStorage.clear());

  function setUp(answer: (query: Record<string, string>) => unknown = () => FOUND) {
    const api = {
      get: vi.fn((path: string, query?: Record<string, string>) => {
        if (path === '/api/v1/search') { const what = answer(query ?? {}); return what instanceof Error ? throwError(() => what) : of(what); }
        return path.endsWith('/download-url') ? of({ download_url: 'https://files.example/a.pdf#page=1' }) : NEVER;
      }),
      post: vi.fn(() => of({})),
    };
    const list = vi.fn(() => of({ data: [{ id: 's1', data: { name: 'Late orders', query_text: 'order late' } }] }));
    TestBed.configureTestingModule({ providers: [
      ...pageProviders(api),
      { provide: EntityService, useValue: { list, getSchema: () => of({ fields: [testChoice('status', ['open', 'closed'])], allowed_actions: [] }) } },
      { provide: MenuService, useValue: { pages: () => [{ route: '/xrm/entity/account/list', icon: 'las la-building' }], offers: () => true, listName: (entity: string) => (entity === 'account' ? 'Accounts' : null) } },
    ] });
    const asked = () => api.get.mock.calls.filter(([path]) => path === '/api/v1/search').map(([, query]) => query);
    return { api, list, asked };
  }

  it('offers saved and recent searches while nothing is searched for', async () => {
    localStorage.setItem('attome-search-recent', '["faisal"]');
    const { asked } = setUp();
    const page = await openInTest(SearchPageComponent);
    expect(asked()).toEqual([]);
    expect(page.text('[data-testid="recent-searches"] ul')).toBe('faisal');
    expect(page.text('[data-testid="kept-searches"] ul')).toBe('Late ordersorder late');
    expect(page.has('[data-testid="search-keep"]')).toBe(false);
    await page.press('[data-testid="search-forget"]');
    expect(page.has('[data-testid="recent-searches"]')).toBe(false);
    expect(localStorage.getItem('attome-search-recent')).toBe('[]');
  });

  it('says so when the saved searches cannot be loaded, unless the person may not have any', async () => {
    const { list } = setUp();
    list.mockImplementation(() => throwError(() => apiErrorOf(500, { error: { code: 'internal', message: 'masked' } }, null)));
    const page = await openInTest(SearchPageComponent);
    expect(page.has('[data-testid="kept-failed"] [data-testid="message-error"]')).toBe(true);
    expect(page.has('[data-testid="message-empty"]')).toBe(false);
    list.mockImplementation(() => throwError(() => apiErrorOf(403, { error: { code: 'forbidden', message: 'no' } }, null)));
    await page.press('[data-testid="kept-failed"] [data-testid="try-again"]');
    expect(page.has('[data-testid="kept-failed"]')).toBe(false);
    expect(page.has('[data-testid="message-empty"]')).toBe(true);
  });

  it('keeps the words in the address', async () => {
    setUp();
    const page = await openInTest(SearchPageComponent);
    await page.type('[data-testid="search-words"]', ' faisal ');
    page.find('[data-testid="search-ask"]').click();
    await page.submit('[data-testid="search-form"]');
    expect(page.navigate.mock.lastCall?.[1]?.queryParams).toEqual({ q: 'faisal', type: null, ask: '1' });
  });

  it('shows the results by record type, with how many there are of each', async () => {
    const { asked } = setUp();
    const page = await openInTest(SearchPageComponent, { q: 'faisal' });
    expect(asked()).toEqual([expect.objectContaining({ q: 'faisal', page: '1', page_size: '50', facets: 'true' })]);
    expect(asked()[0]).not.toHaveProperty('mode');
    expect([...page.page.querySelectorAll('[data-group] h2')].map(one => one.textContent?.trim())).toEqual(['Accounts7', 'contact1']);
    expect(page.text('[data-hit="a1"]')).toContain('Al-Faisal Trading');
    expect(page.text('[data-hit="a1"] .row-note')).toBe('Riyadh');
    expect(page.text('[data-hit="a2"]')).toContain('names.unnamed');
    expect(page.find<HTMLAnchorElement>('[data-hit="c1"] a').getAttribute('href')).toBe('/xrm/entity/contact/form?id=c1');
    expect(page.has('[data-testid="search-closest"]')).toBe(false);
    // What was found is offered again the next time.
    expect(localStorage.getItem('attome-search-recent')).toBe('["faisal"]');
  });

  it('narrows to one record type and keeps the others on offer', async () => {
    const { asked } = setUp(query => (query['q'].includes('entity:') ? { ...FOUND, items: [hit('contact', 'c1', 'Sara Al-Faisal')], facets: counts(['contact', 1]) } : FOUND));
    const page = await openInTest(SearchPageComponent, { q: 'faisal' });
    page.part(PickListComponent).picked.emit('contact');
    expect(page.navigate.mock.lastCall?.[1]?.queryParams).toEqual({ type: 'contact' });
    await page.give({ type: 'contact' });
    expect(asked().at(-1)).toMatchObject({ q: 'faisal entity:contact' });
    expect(page.part(PickListComponent).items().map(one => `${one.name} ${one.count}`)).toEqual(['searchPage.everything 8', 'Accounts 7', 'contact 1']);
  });

  it('turns the page when there is more than one', async () => {
    const { asked } = setUp(() => ({ ...FOUND, total: { kind: 'at_least', value: 500 } }));
    const page = await openInTest(SearchPageComponent, { q: 'faisal' });
    const pager = page.part(PagerComponent);
    expect([pager.total(), pager.about()]).toEqual([500, true]);
    pager.pageChange.emit(2);
    await page.settle();
    expect(asked().at(-1)).toMatchObject({ page: '2' });
    // Other words begin at the first page again.
    await page.give({ q: 'sara' });
    expect(asked().at(-1)).toMatchObject({ q: 'sara', page: '1' });
  });

  it('says how a question was read, and answers it with its sources', async () => {
    const { asked } = setUp(() => ({ ...FOUND, facets: null, ask: {
      status: 'parsed', filter: { entity: 'account', where: { kind: 'and', all: [{ kind: 'compare', field: 'status', op: 'eq', value: 'open' }, { kind: 'or', any: [] }] } },
      answer: { answer: 'Two are open.', citations: [{ entity: 'account', record_id: 'a1', title: 'Al-Faisal Trading' }] },
    } }));
    const page = await openInTest(SearchPageComponent, { q: 'how many are open', ask: '1' });
    expect(asked()[0]).toMatchObject({ mode: 'ask' });
    expect(page.text('[data-testid="search-answer"]')).toContain('Two are open.');
    expect(page.find('[data-testid="search-answer"] a').getAttribute('href')).toBe('/xrm/entity/account/form?id=a1');
    const read = [...page.page.querySelectorAll('[data-testid="search-read-as"] li')].map(one => one.textContent?.trim());
    expect(read).toHaveLength(3);
    expect(read[0]).toBe('Accounts');
    expect(read[1]).toContain('Open');
    expect(read[2]).toBe('searchPage.readMore');
  });

  it('says so when a question could not be read, or no record has every word', async () => {
    setUp(() => ({ ...FOUND, relaxed: true, items: [hit('account', 'a1', 'Zenith', { matched_legs: ['R5.word1'] })], ask: { status: 'declined', filter: null, answer: null } }));
    const page = await openInTest(SearchPageComponent, { q: 'zenth', ask: '1' });
    expect(page.text('[data-testid="search-answer"]')).toBe('searchPage.askDeclined');
    expect(page.has('[data-testid="search-closest"]')).toBe(true);
  });

  it('shows the text a record was found by under its name', async () => {
    const passages = [{ text: 'The roof leaked.', marks: [{ start: 4, length: 4 }], source_entity: 'note' }];
    setUp(() => ({ ...FOUND, items: [hit('account', 'a1', 'Gulf Falcon Logistics', { passages }), hit('account', 'a2', 'Roof Repairs')] }));
    const page = await openInTest(SearchPageComponent, { q: 'roof' });
    expect(page.text('[data-hit="a1"] xrm-search-passage')).toContain('The roof leaked.');
    expect(page.text('[data-hit="a1"] mark')).toBe('roof');
    // Its name has the word already, so the server sent nothing more.
    expect(page.has('[data-hit="a2"] xrm-search-passage')).toBe(false);
  });

  it('says in words that nothing was found, and that it failed', async () => {
    let answer: unknown = { ...FOUND, items: [], total: { kind: 'exact', value: 0 }, facets: counts() };
    setUp(() => answer);
    const page = await openInTest(SearchPageComponent, { q: 'nobody' });
    expect(page.text('base-message')).toContain('searchPage.none');
    answer = Object.assign(new Error('x'), apiErrorOf(503, { error: 'unavailable', message: 'x' }, null));
    await page.give({ q: 'somebody' });
    expect(page.text('base-message')).toContain('words for the error');
  });

  it('opens a file at the page the words stand on', async () => {
    setUp(() => ({ ...FOUND, items: [hit('attome_document', 'd1', 'Contract.pdf', { page: 12 })], facets: counts(['attome_document', 1]) }));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const page = await openInTest(SearchPageComponent, { q: 'penalty' });
    await page.press('[data-hit="d1"] button');
    expect(open).toHaveBeenCalledWith('https://files.example/a.pdf#page=12', '_blank', 'noopener');
    open.mockRestore();
  });

  it('saves a search as it is narrowed, and tells of new results', async () => {
    const { api } = setUp();
    const page = await openInTest(SearchPageComponent, { q: 'faisal', type: 'account' });
    await page.press('[data-testid="search-keep"]');
    expect(page.find<HTMLInputElement>('[data-testid="keep-name"]').value).toBe('faisal');
    await page.type('[data-testid="keep-name"]', 'Faisal companies');
    page.find('[data-testid="keep-tells"]').click();
    await page.submit('#keep-search');
    expect(api.post.mock.calls[0].slice(0, 2)).toEqual(['/api/v1/saved_search', { name: 'Faisal companies', query_text: 'faisal entity:account', alert_enabled: true }]);
    expect(page.has('#keep-search')).toBe(false);
    expect(page.text('[data-done]')).toBe('searchPage.saved');
  });

  it('puts the chosen type in place of one written in the words', () => {
    expect(inType('acme entity:contact', 'account')).toBe('acme entity:account');
    expect(inType('acme type:contact', '')).toBe('acme type:contact');
  });
});
