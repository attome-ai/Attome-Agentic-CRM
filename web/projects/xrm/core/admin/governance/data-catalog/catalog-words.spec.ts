import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { beforeEach, describe, expect, it } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { CatalogWords, fieldOf } from './catalog-words';
import type { CatalogAsset } from './data-catalog.service';

const asset = (more: Partial<CatalogAsset>): CatalogAsset => ({
  id: 'a-1', kind: 'entity', ref: 'contact', parent_ref: null, name_en: 'Contact', name_ar: null, description_en: null, description_ar: null, description_status: 'missing',
  domain_ref: null, label: null, node: null, row_version: 0, updated_at: '2026-12-20T08:00:00Z', ...more,
});

describe('CatalogWords', () => {
  let words: CatalogWords;
  let speak: (language: string) => void;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    const lang = TestBed.inject(LangService) as unknown as { current: { set(language: string): void } };
    speak = language => lang.current.set(language);
    words = TestBed.inject(CatalogWords);
  });

  it('names a thing in the language of the reader', () => {
    const field = asset({ kind: 'attribute', ref: 'contact.email', parent_ref: 'contact', name_en: 'Email', name_ar: 'البريد' });
    expect(words.name(field)).toBe('Email');
    speak('ar');
    expect(words.name(field)).toBe('البريد');
    expect(words.name(asset({ kind: 'attribute', ref: 'contact.vat_number', parent_ref: 'contact', name_en: null }))).toBe('Vat number');
  });

  it('never shows the code of an agent action', () => {
    expect(words.name(asset({ kind: 'agent_tool', ref: 'agent.delegate', name_en: 'agent.delegate' }))).toBe('Delegate agent');
  });

  it('describes it in the other language when there is nothing in the reader\'s, and shortens that in a list', () => {
    const described = asset({ description_ar: `${'ش'.repeat(100)}  ${'ر'.repeat(100)}` });
    expect(words.description(described)).toHaveLength(202);
    expect(words.brief(described)).toHaveLength(140);
    expect(words.brief(described).endsWith('…')).toBe(true);
    expect(words.brief(asset({}))).toBe('');
  });

  it('knows the field of a reference', () => {
    expect(fieldOf('contact.email')).toBe('email');
  });
});
