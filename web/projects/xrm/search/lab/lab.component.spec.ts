import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { searchLabAr, searchLabEn } from '../search-lab.i18n';
import { CHECKS } from './checks';
import { SearchLabComponent } from './lab.component';

const HIT = {
  entity_logicalname: 'account', record_id: 'a1', title: 'Zenith Logistics', subtitle: null, score: 0.0312, matched_legs: ['R3.lexical', 'R9.unknown'], page: null,
  explain: { boost: 2, boost_added: 0, fused: 0.01, leg_values: {}, legs: [], opened: 0, owner: 0.1, team: 0, pinned: false, score: 0.0312, synonyms: ['firm'] },
};

describe('the search lab', () => {
  function setUp(route: (q: string) => string | null, matched_legs = HIT.matched_legs) {
    const api = { get: vi.fn((_path: string, query?: Record<string, string>) => {
      const taken = route(query?.['q'] ?? '');
      if (!taken) return throwError(() => apiErrorOf(422, { error: 'validation_error', message: 'x' }, null));
      return of({ items: [{ ...HIT, matched_legs }], total: { kind: 'exact', value: 1 }, page: 1, page_size: 10, has_more: false, route: taken, degraded: ['R4.vector'], facets: null, route_hint: null });
    }) };
    TestBed.configureTestingModule({ providers: pageProviders(api) });
    return api;
  }

  it('says what a search is taken for, and why each result is there', async () => {
    const api = setUp(() => 'hybrid');
    const page = await openInTest(SearchLabComponent);
    await page.type('[data-testid="lab-query"]', 'zenith transport company');
    await page.submit('[data-testid="lab-form"]');
    expect(api.get.mock.lastCall?.[1]).toMatchObject({ q: 'zenith transport company', explain: 'true', audience: 'human', page_size: '10' });
    expect(page.text('[data-testid="lab-answer"]')).toContain('searchLab.route.hybrid searchLab.asExpected');
    expect(page.text('[data-testid="lab-answer"]')).toContain('searchLab.leg.vector');
    const [row] = page.rows('lab-results');
    // A way that came after this page was written keeps its own name.
    for (const said of ['Zenith Logistics', 'searchLab.leg.lexical and R9.unknown', 'searchLab.why.boost 2', 'searchLab.why.owner', 'searchLab.why.synonyms firm', '0.0312']) expect(row).toContain(said);
  });

  it('names a way once however many words took it, and says when a word stood in a note or an email', async () => {
    setUp(() => 'hybrid', ['R4.word1', 'R4.word2', 'R5.word1', 'R4.word2.timeline']);
    const page = await openInTest(SearchLabComponent);
    await page.type('[data-testid="lab-query"]', 'zenith transport company');
    await page.submit('[data-testid="lab-form"]');
    expect(page.rows('lab-results')[0]).toMatch(/searchLab\.leg\.word, searchLab\.leg\.alike,? and searchLab\.leg\.timeline searchLab\.leg\.word(?! *,)/);
  });

  it('runs the checks one after the other and names the one that went wrong', async () => {
    setUp(q => (q.startsWith('term0') ? null : q === 'INV-9001' ? 'exact' : 'hybrid'));
    const page = await openInTest(SearchLabComponent);
    await page.press('[data-run="number"]');
    expect(page.rows('lab-checks')[0]).toContain('searchLab.state.passed');
    await page.press('[data-testid="lab-run-all"]');
    await vi.waitFor(() => expect(page.find<HTMLButtonElement>('[data-testid="lab-run-all"]').disabled).toBe(false));
    await page.settle();
    const rows = page.rows('lab-checks');
    const row = (key: string) => rows[CHECKS.findIndex(one => one.key === key)];
    expect(row('long')).toContain('searchLab.state.passed');
    expect(row('phrase')).toContain('searchLab.takenWrongly searchLab.route.hybrid searchLab.route.phrase');
  });

  it('has words for every check in both languages', () => {
    for (const { searchLab } of [searchLabEn, searchLabAr]) expect(Object.keys(searchLab.checks)).toEqual(CHECKS.map(one => one.key));
  });
});
