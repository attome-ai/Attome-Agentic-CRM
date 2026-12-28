import { MenuService } from '@attome/xrm/core/admin/data';
import { AnyRecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../testing/admin';
import { testChoice, testField } from '../testing/list';
import { openInTest } from '../testing/page';
import { SearchSettingsComponent } from './search-settings.component';
import type { SearchEntitySettings } from './services/search-page.service';

const SETTINGS: SearchEntitySettings = {
  entity: 'account', enabled: false, boost: 2, max_age_days: 365, document_embedding: true, image_embedding: false, row_version: 4,
  attributes: [{ attribute: 'name', mode: 'text', weight: 3 }, { attribute: 'gone', mode: 'off', weight: 1 }],
};
const many = (...items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 100 });

describe('search settings', () => {
  function setUp(answers: Record<string, unknown> = {}) {
    const page = adminPage('/api/v1/admin/search/', {
      size: { rows: 1200, bytes: 4096, entities: [{ entity: 'account', rows: 1000 }, { entity: 'lead', rows: 200 }] },
      status: { backlog: { events: 3, lag_seconds: 240 }, sizes: [{ entity_logicalname: 'account', bytes: 2048, row_count: 1000, measured_at: '2026-12-20T00:00:00Z' }] },
      quality: { days: 30, searches: 50, zero_result_rate: 0.1, refinement_rate: 0.24, by_entity: [{ entity: 'account', searches: 12, refinement_rate: 0.1 }] },
      synonyms: many({ id: 'y1', terms: ['invoice', 'bill'], lang: null }), stopwords: many({ word: 'company', lang: 'en' }),
      pins: many({ id: 'p1', query_norm: 'price list', entity_logicalname: 'account', record_id: 'a1', position: 1 }),
      'entities/account': SETTINGS, 'put entities/account': { ...SETTINGS, boost: 3, row_version: 5 },
      ...answers,
    }, { providers: [{ provide: MenuService, useValue: { pages: () => [], offers: () => true } }, { provide: EntityService, useValue: {
      getSchema: () => of({ allowed_actions: [], fields: [
        { ...testField('name'), display_name: 'Name' }, { ...testField('cr_number'), display_name: 'Registration number' }, { ...testField('iban'), display_name: 'IBAN', is_sensitive: true },
        { ...testField('credit_limit', 'currency'), display_name: 'Credit limit' }, { ...testChoice('industry', ['retail']), display_name: 'Industry' },
      ] }),
      list: () => of({ data: [] }),
    } }] });
    return page;
  }

  it('shows how search is doing', async () => {
    setUp();
    const page = await openInTest(SearchSettingsComponent);
    const figure = (name: string) => page.text(`[data-figure="${name}"] .figure-value`);
    expect(['records', 'waiting', 'searches', 'nothing', 'again'].map(figure)).toEqual(['1,200', '3', '50', '10%', '24%']);
    expect(page.rows('search-types')[0]).toContain('1,000');
  });

  it('opens the settings of a record type in the address', async () => {
    setUp();
    const page = await openInTest(SearchSettingsComponent);
    page.part(TypePickerComponent, 'base-data-table').value.set('lead');
    await page.settle();
    expect(page.navigate.mock.lastCall?.[1]?.queryParams).toEqual({ type: 'lead' });
  });

  // regression: saving used to reset the order, the age limit and the comparing of files to their defaults, because it sent the fields only.
  it('sends back what it does not show, and leaves out fields the type no longer has', async () => {
    const { sent } = setUp();
    const page = await openInTest(SearchSettingsComponent, { type: 'account' });
    expect([...page.page.querySelectorAll('[data-field]')].map(one => one.getAttribute('data-field'))).toEqual(['name', 'cr_number', 'industry']);
    expect(page.find<HTMLSelectElement>('[data-field="cr_number"]').value).toBe('');
    expect(page.find<HTMLButtonElement>('button[form="type-search"]').disabled).toBe(true);
    await page.type('[data-testid="type-boost"]', '3');
    await page.type('[data-field="cr_number"]', 'key', 'change');
    await page.submit('#type-search');
    expect(sent).toEqual([['put', 'entities/account', {
      enabled: false, boost: 3, max_age_days: 365, document_embedding: true, image_embedding: false,
      attributes: [{ attribute: 'cr_number', mode: 'key', weight: 1 }, { attribute: 'name', mode: 'text', weight: 3 }],
    }, { ifMatch: 4 }]]);
    expect(page.text('[data-done]')).toBe('searchSettings.saved');
    // The next save is made on what the server answered with.
    await page.type('[data-testid="type-days"]', '');
    page.find('[data-testid="type-found"]').click();
    await page.submit('#type-search');
    expect(sent[1][2]).toMatchObject({ enabled: true, max_age_days: null, boost: 3 });
    expect((sent[1] as unknown[])[3]).toEqual({ ifMatch: 5 });
  });

  it('adds words with the same meaning, two at least', async () => {
    const { sent } = setUp();
    const page = await openInTest(SearchSettingsComponent, { tab: 'synonyms' });
    expect(page.rows('synonyms')[0]).toContain('invoice, bill');
    await page.press('[data-testid="search-add"]');
    await page.type('[data-testid="add-words"]', 'offer, ');
    expect(page.find<HTMLButtonElement>('button[form="search-add"]').disabled).toBe(true);
    await page.type('[data-testid="add-words"]', 'offer، quote, offer');
    await page.submit('#search-add');
    expect(sent).toEqual([['post', 'synonyms', { terms: ['offer', 'quote'] }]]);
    expect(page.text('[data-done]')).toBe('searchSettings.added.synonyms');
    await page.press('[data-remove="y1"]');
    expect(sent.at(-1)).toEqual(['delete', 'synonyms/y1']);
  });

  it('ignores a word, and says which language it is', async () => {
    const { sent } = setUp();
    const page = await openInTest(SearchSettingsComponent, { tab: 'ignored' });
    await page.press('[data-testid="search-add"]');
    await page.type('[data-testid="add-words"]', 'شركة');
    await page.submit('#search-add');
    expect(sent).toEqual([['post', 'stopwords', { word: 'شركة', lang: 'ar' }]]);
    await page.press('[data-remove="company"]');
    expect(sent.at(-1)).toEqual(['delete', 'stopwords/company']);
  });

  it('fixes a record chosen by its name', async () => {
    const { sent } = setUp();
    const page = await openInTest(SearchSettingsComponent, { tab: 'fixed' });
    expect(page.rows('fixed-results')[0]).toContain('name of a1');
    expect(page.find('[data-testid="fixed-results"] tbody a').getAttribute('href')).toBe('/xrm/entity/account/form?id=a1');
    await page.press('[data-testid="search-add"]');
    await page.type('[data-testid="add-words"]', 'prices');
    page.part(AnyRecordPickerComponent, '#search-add').value.set({ entity: 'lead', id: 'l7' });
    await page.type('[data-testid="pin-place"]', '2');
    await page.submit('#search-add');
    expect(sent).toEqual([['post', 'pins', { query: 'prices', entity: 'lead', record_id: 'l7', position: 2 }]]);
  });

  it('keeps the form open when it is refused', async () => {
    adminPage('/api/v1/admin/search/', { synonyms: many() }, { refuse: 'synonyms', providers: [{ provide: EntityService, useValue: { list: () => of({ data: [] }) } }] });
    const page = await openInTest(SearchSettingsComponent, { tab: 'synonyms' });
    await page.press('[data-testid="search-add"]');
    await page.type('[data-testid="add-words"]', 'offer, quote');
    await page.submit('#search-add');
    expect(page.text('#search-add [data-failed]')).toBe('words for the error');
  });
});
