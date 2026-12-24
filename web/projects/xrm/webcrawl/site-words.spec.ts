import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { FAULTS, type PageState, canTake, pageState } from './site-words';
import type { SitePage } from './sites.service';
import { webcrawlAr, webcrawlEn } from './webcrawl.i18n';

const crate = resolve(process.cwd(), '../crates/engine/attome-webcrawl/src');
const rust = (file: string): string => readFileSync(resolve(crate, file), 'utf-8').split('#[cfg(test)]')[0];

const PAGE: SitePage = {
  id: 'p1', url_path: '/a', title: 'A', size_bytes: 10, status: 'crawled', fault: null, has_text: true, file_status: null, missing_count: 0,
  alias_of: null, imported_data_item_ref: null, item_state: null, language: 'en',
};

describe('the words for crawled sites', () => {
  it('has words for every reason the server gives', () => {
    const texts = ['safety.rs', 'crawl.rs', 'schedule.rs'].map(rust).join('\n');
    const patterns = [
      // FetchError::code()
      /=> "([a-z_]+)"\.to_owned\(\)/g, /=> format!\("([a-z_]+):\{/g,
      // what a crawl notes on the site and on its run
      /Some\("([a-z_]+)"\)\)\s*\.await/g, /Some\("([a-z_]+)"\), 0\)/g, /note\(db, target_id, "([a-z_]+)"\)/g, /Some\(format!\("([a-z_]+):\{/g,
      /then\(\|\| "([a-z_]+)"\.to_owned\(\)\)/g, /unwrap_or_else\(\|\| "([a-z_]+)"\.to_owned\(\)\)/g, /last_error = '([a-z_]+)'/g, /format!\("([a-z_]+):\{\}"/g,
    ];
    const sent = [...new Set(patterns.flatMap(pattern => [...texts.matchAll(pattern)].map(match => match[1])))].sort();
    expect(sent).toEqual([...FAULTS].sort());
    for (const { webcrawl } of [webcrawlEn, webcrawlAr]) expect(Object.keys(webcrawl.fault).sort()).toEqual([...FAULTS.filter(one => one !== 'http'), 'other'].sort());
  });

  it('says where a page stands', () => {
    const site = { languages: [] as string[], watch_only: false };
    const cases: [Partial<SitePage>, PageState, Partial<typeof site>?][] = [
      [{}, 'ready'],
      [{ language: 'fr' }, 'otherLanguage', { languages: ['ar', 'en'] }],
      [{}, 'seen', { watch_only: true }],
      [{ has_text: false }, 'noText'],
      [{ status: 'pending', has_text: false }, 'waiting'],
      [{ status: 'failed', fault: 'timeout', has_text: false }, 'unread'],
      [{ status: 'failed', fault: 'http:404' }, 'gone'],
      [{ alias_of: 'p2' }, 'same'],
      [{ status: 'document', has_text: false }, 'fileComing'],
      [{ status: 'document', has_text: false, file_status: 'rejected' }, 'fileRefused'],
      [{ status: 'document', has_text: false, file_status: 'clean' }, 'noText'],
      [{ status: 'document', has_text: false, fault: 'too_large:5' }, 'unread'],
      [{ status: 'document', has_text: false }, 'file', { watch_only: true }],
      [{ status: 'document', file_status: 'clean' }, 'ready'],
      [{ imported_data_item_ref: 'k1', item_state: 'published' }, 'published'],
      // An item without a state is not found by search: a draft.
      [{ imported_data_item_ref: 'k1' }, 'draft'],
      [{ imported_data_item_ref: 'k1', item_state: 'expired', status: 'failed', fault: 'http:410' }, 'retired'],
    ];
    for (const [page, state, settings] of cases) expect(pageState({ ...PAGE, ...page }, { ...site, ...settings }), JSON.stringify(page)).toBe(state);
    expect((['ready', 'draft', 'published', 'same', 'gone'] as const).map(canTake)).toEqual([true, true, false, false, false]);
  });
});
