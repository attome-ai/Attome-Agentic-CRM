import { describe, expect, it } from 'vitest';

import type { Block, PageSummary } from './services/content-admin.service';
import {
  type PageFacts, type PagePart, addressFault, addressFor, blocksOf, checkPage, factsOf, fits, hasTitle, isBare, newPart, pageTree, plainText, saysFirst, toDoc, whatIs, withAllBelow,
} from './web-page';

const FACTS: PageFacts = { title: 'Guide', address: '/guide', reviewBy: '', related: [], search: {} };
const block = (kind: Block['kind'], props: Record<string, unknown>, id = `${kind}-1`): Block => ({ id, kind, props });
const keys = (blocks: Block[], facts: Partial<PageFacts> = {}) => checkPage(toDoc({ ...FACTS, ...facts }, blocks)).map(({ key }) => key);
const at = (id: string, title: string, parent: string | null = null): PageSummary => ({
  id, title, parent_page_id: parent, content_space_id: 's1', url_path: `/${id}`, status: 'draft', updated_at: '2026-12-01T00:00:00Z',
});

describe('a web page under edit', () => {
  it('is saved as it was read, columns and all', () => {
    const blocks = [
      block('heading', { text: 'Hello', level: 1 }),
      block('columns', { gap: 'wide', columns: [{ blocks: [block('rich_text', { html: '<p>Left</p>' })] }, { blocks: [] }] }),
      block('component', { component_key: 'cta-banner', heading: 'Go', href: '/go' }),
    ];
    const doc = toDoc(FACTS, blocks);
    expect(blocksOf(doc)).toEqual(blocks);
    expect(factsOf(doc)).toEqual(FACTS);
    expect(doc.root.children?.[1].children?.map(({ type }) => type)).toEqual(['column', 'column']);
  });

  it('knows the ready-made parts by what they are', () => {
    expect(whatIs(newPart('price'))).toBe('price');
    expect(whatIs(newPart('heading'))).toBe('heading');
    expect(whatIs({ type: 'component', props: { component_key: 'newsletter-signup' } })).toBe('newsletter');
  });

  it('starts with the title of the page as its first heading, and with smaller ones after it', () => {
    expect(newPart('heading', 'Guide').props).toEqual({ text: 'Guide', level: 1 });
    expect(newPart('heading').props).toEqual({ text: '', level: 2 });
    expect(hasTitle(toDoc(FACTS, [block('heading', { text: 'x', level: 2 })]))).toBe(false);
    expect(hasTitle(toDoc(FACTS, [block('columns', { columns: [{ blocks: [block('heading', { text: 'x', level: 1 })] }] })]))).toBe(true);
  });

  it('keeps columns on the page itself, at most four in a row', () => {
    const page: PagePart = { type: 'page', children: [] };
    const row = newPart('columns');
    expect(fits(row, page)).toBe(true);
    expect(fits(newPart('image'), row.children![0])).toBe(true);
    expect(fits(newPart('columns'), row.children![0])).toBe(false);
    expect(fits(newPart('image'), row)).toBe(false);
    const full: PagePart = { type: 'columns', children: [1, 2, 3, 4].map(() => newPart('column')) };
    expect(fits(newPart('column'), full)).toBe(false);
    // One of its own may still change places.
    expect(fits(full.children![0], full)).toBe(true);
  });

  it('is told apart from others by what it says first', () => {
    expect(plainText('<p>Fish &amp; <b>chips</b></p><p>daily</p>')).toBe('Fish & chips daily');
    expect(saysFirst({ type: 'rich_text', props: { html: '<p>Fish</p>' } })).toBe('Fish');
    expect(saysFirst({ type: 'component', props: { component_key: 'testimonial-grid', quote: 'Great' } })).toBe('Great');
    expect(saysFirst({ type: 'chart', props: { query_id: 'q1' } })).toBe('');
  });
});

describe('what keeps a page from being saved', () => {
  it('names each part the server would refuse, and what a visitor would miss', () => {
    expect(keys([
      block('heading', { text: ' ' }), block('rich_text', { html: '<p> </p>' }), block('alert', { message: '' }), block('image', { src: '', alt: '' }),
      block('data_table', { query_id: '' }), block('chart', {}), block('form', { entity: '' }),
    ])).toEqual(['noText', 'noText', 'noText', 'noPicture', 'noAlt', 'noQuery', 'noQuery', 'noType']);
    expect(keys([block('image', { src: '/a.png', alt: 'Sofa' }), block('form', { entity: 'lead', fields: [] })])).toEqual(['noFields']);
    expect(checkPage(toDoc(FACTS, [block('form', { entity: 'lead', fields: [] })]))[0].level).toBe('warning');
  });

  // regression: a page made from a landing page template could not be saved, and only the server said why.
  it('asks for the marketing form of a landing page', () => {
    expect(keys([block('form', { marketing_form_id: '' })])).toEqual(['noForm']);
    expect(keys([block('form', { marketing_form_id: 'f1' })])).toEqual([]);
  });

  it('looks into columns, and says where', () => {
    const doc = toDoc(FACTS, [block('columns', { columns: [{ blocks: [block('heading', { text: '' })] }, { blocks: [] }] })]);
    expect(checkPage(doc).map(({ key, path }) => [key, path])).toEqual([['noText', '/root/children/0/children/0/children/0'], ['emptyColumn', '/root/children/0/children/1']]);
  });

  it('lets a banner stand without words of its own, but not without somewhere to go', () => {
    expect(keys([block('component', { component_key: 'cta-banner' })])).toEqual(['noLink']);
    expect(keys([block('component', { component_key: 'pricing-table' })])).toEqual(['stillEmpty']);
    expect(isBare({ type: 'component', props: { component_key: 'cta-banner' } })).toBe(false);
    expect(isBare({ type: 'component', props: { component_key: 'pricing-table' } })).toBe(true);
    expect(isBare({ type: 'image', props: { src: '/a.png', alt: '' } })).toBe(false);
  });

  it('needs a title and an address that is its own', () => {
    expect(keys([], { title: ' ', address: 'guide' })).toEqual(['noTitle', 'badAddress', 'nothing']);
    expect(['/', '/guide', '/guide/first-steps', '/دليل'].map(addressFault)).toEqual([null, null, null, null]);
    expect(['', 'guide', '/guide/', '/Guide', '/a//b', '/a b', '/a.b'].map(addressFault)).toEqual(Array(7).fill('badAddress'));
    expect(['/xrm/entity', '/portal', '/api', '/quote/sofa'].map(addressFault)).toEqual(Array(4).fill('takenAddress'));
    expect(addressFault('/portals')).toBeNull();
  });
});

describe('the pages of a site', () => {
  const pages = [at('b', 'Beds'), at('b2', 'Bunk beds', 'b'), at('a', 'About us'), at('b1', 'Boxes', 'b'), at('lost', 'Lost', 'gone'), at('b11', 'Lids', 'b1')];

  // regression: a page whose parent was deleted was in no list.
  it('stand below one another by title, and at the top when their own page is gone', () => {
    expect(pageTree(pages, 'en').map(({ id, depth }) => [id, depth])).toEqual([['a', 0], ['b', 0], ['b1', 1], ['b11', 2], ['b2', 1], ['lost', 0]]);
  });

  it('are found with everything below them', () => {
    expect([...withAllBelow(pages, 'b')].sort()).toEqual(['b', 'b1', 'b11', 'b2']);
  });

  it('get their address from their title and the page above', () => {
    expect(addressFor('First steps!', '/guide')).toBe('/guide/first-steps');
    expect(addressFor('Crème brûlée', '/')).toBe('/creme-brulee');
    expect(addressFor('الأسعار', null)).toBe('');
  });
});
