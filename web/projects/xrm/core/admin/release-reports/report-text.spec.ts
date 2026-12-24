import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { type Described, ReportWords, changesOf } from './report-text';

const item = (kind: string, detail: Record<string, unknown> = {}, field: string | null = 'rating'): Described =>
  ({ kind, entity_logicalname: 'contact', field_logicalname: field, object_kind: 'view', detail });

describe('release report words', () => {
  function words() {
    TestBed.configureTestingModule({ providers: pageProviders({ get: () => of({ fields: [], relationships: [] }) }) });
    // The stub writes the key and then every value.
    const lang = TestBed.inject(LangService);
    lang.translate = (key: string, values?: Record<string, unknown>) => key.startsWith('releaseReport.text.') ? `${key.slice(19)}|${JSON.stringify(values)}` : [key, ...Object.values(values ?? {})].join(' ');
    return TestBed.inject(ReportWords);
  }

  it('reads what a release is made of', () => {
    expect(changesOf('0.1.2: platform/platform/0042-audit-names, product/sales/0034-tax')).toEqual({
      version: '0.1.2', changes: [{ scope: 'platform', name: 'Audit names' }, { scope: 'sales', name: 'Tax' }],
    });
    expect(changesOf('by hand')).toEqual({ version: '', changes: [{ scope: '', name: 'By hand' }] });
  });

  it('calls a release by its first change and how many more there are', () => {
    const say = words();
    expect(say.release('0.1.2: product/sales/0034-tax')).toBe('Tax');
    expect(say.release('0.1.2: a/b/0001-one, a/b/0002-two, a/b/0003-three')).toBe('releaseReport.andMore One 2 2');
  });

  it('counts, and names the field and the types', () => {
    const say = words();
    expect(say.sentence(item('field_deleted', { archived: 1200 }))).toMatch(/^field_deleted\|.*"count":1200,"n":"1,200","field":"Rating","type":"contact"/);
    expect(say.sentence(item('conversion_nulled', { nulled: 3, from: 'text', to: 'number' }))).toMatch(/"count":3.*"from":"Text","to":"Number"/);
    // A count nobody wrote down is none, which the text words as "some".
    expect(say.sentence(item('required_empty'))).toContain('"count":0');
  });

  it('picks the sentence by what happened', () => {
    const say = words();
    const key = (kind: string, detail = {}, field?: string | null) => say.sentence(item(kind, detail, field)).replaceAll(/\|\{[^}]*\}/g, '');
    expect(['renamed', 'removed', 'type', 'other'].map(change => key('breaking_api_change', { change }))).toEqual(['breaking_renamed', 'breaking_removed', 'breaking_type', 'breaking_other']);
    expect([key('conflict'), key('conflict', { rule: 'Credit limit' }, null)]).toEqual(['conflict', 'conflict_rule']);
    expect([key('customisation_affected', { change: 'renamed', to: 'score' }), key('customisation_affected')]).toEqual(['customisation_renamed', 'customisation_removed']);
    expect([key('customer_object_adjusted', { change: 'deactivated' }), key('customer_object_adjusted'), key('customer_object_removed')])
      .toEqual(['customer_object deactivated', 'customer_object adjusted', 'customer_object taken_out']);
    expect(key('something_new')).toBe('unknown');
  });

  it('writes a value, and says when there is none', () => {
    const say = words();
    expect([null, '', true, 1200, 'Gold', { a: 1 }].map(value => say.value(value))).toEqual(['releaseReport.empty', 'releaseReport.empty', 'ui.yes', '1,200', 'Gold', '{"a":1}']);
  });
});
