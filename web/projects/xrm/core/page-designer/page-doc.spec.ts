import type { PageDoc, PageNode } from '@attome/xrm/core/page-runtime';
import { describe, expect, it } from 'vitest';

import {
  type Found, MOST_LEVELS, MOST_READS, changedPart, checkPage, eventsOf, fits, isAddress, isOnPortal, nameFrom, newPage, newPart, ownName, partsOf, sourceOf, sourcesOf, toDesign, wholePage,
  worksOnPortal,
} from './page-doc';

const VIEW = '11111111-1111-4111-8111-111111111111';
const page = (children: PageNode[], more: Partial<PageDoc> = {}): PageDoc => ({ page_type: 'custom', title_en: 'Home', title_ar: 'الرئيسية', root: { id: 'main', type: 'container', children }, ...more });
const both = (title: string) => ({ title_en: title, title_ar: title });
const there = (): Found => 'there';
const keys = (doc: PageDoc, found: Parameters<typeof checkPage>[1] = there, links: Parameters<typeof checkPage>[2] = null) => checkPage(doc, found, links).map(({ level, key, node }) => [level, key, node?.id ?? null]);

describe('a page in the designer', () => {
  it('gives every section a list of parts, and tells the server the same', () => {
    const doc = page([{ id: 'deals', type: 'container' }, { id: 'more', type: 'tabs', children: [{ id: 'one', type: 'container' }] }]);
    const { doc: ready, filled } = toDesign(doc);
    expect(ready.root.children![0].children).toEqual([]);
    expect(filled).toEqual(['/root/children/0/children', '/root/children/1/children/0/children'].map(path => ({ op: 'set', path, value: [] })));
    expect(doc.root.children![0]).not.toHaveProperty('children');
  });

  it('starts a page for what it is to be used for', () => {
    expect(newPage('record', 'e1')).toMatchObject({ page_type: 'record', entity: 'e1' });
    expect(newPage('custom', 'e1')).not.toHaveProperty('entity');
    expect(newPage('portal')).toMatchObject({ audience: 'portal', root: { children: [] } });
    expect(wholePage(newPage('custom')).map(command => 'path' in command && command.path)).toEqual(['/page_type', '/title_en', '/title_ar', '/root']);
  });

  it('names it after its title, by a name nothing else has', () => {
    expect(nameFrom('Sales: win & loss!', new Set())).toBe('sales-win-loss');
    expect(nameFrom('Café', new Set(['cafe', 'cafe-2']))).toBe('cafe-3');
    expect(nameFrom('الرئيسية', new Set())).toBe('page');
  });

  it('gives new parts ids nothing on the page has', () => {
    const doc = page([{ id: 'container_1', type: 'container', children: [{ id: 'list_1', type: 'list' }] }]);
    expect(newPart(doc, 'list')).toEqual({ id: 'list_2', type: 'list' });
    expect(newPart(doc, 'tabs')).toEqual({
      id: 'tabs_1', type: 'tabs', children: [{ id: 'container_2', type: 'container', children: [] }, { id: 'container_3', type: 'container', children: [] }],
    });
  });

  it('puts only sections into tabs, and leaves a list alone that is one', () => {
    const list = { id: 'l', type: 'list' };
    expect(fits(list, { type: 'container' })).toBe(true);
    expect(fits(list, { type: 'tabs', children: [] })).toBe(false);
    expect(fits(list, { type: 'tabs', children: [list] })).toBe(true);
    expect(fits({ type: 'container' }, { type: 'tabs', children: [] })).toBe(true);
    expect(fits(list, { type: 'text' })).toBe(false);
  });

  it('keeps what a part has when one thing changes, and stores nothing for nothing', () => {
    const part: PageNode = { id: 'l', type: 'list', binding: { view: VIEW }, props: { title_en: 'Deals', fields: ['name'], reply: { to: 'x' } } };
    expect(changedPart(part, { binding: { entity: 'deal', related_by: undefined, where: [] }, props: { fields: undefined, title_ar: 'صفقات' } }))
      .toEqual({ id: 'l', type: 'list', binding: { entity: 'deal' }, props: { title_en: 'Deals', title_ar: 'صفقات', reply: { to: 'x' } } });
    expect(changedPart({ id: 'b', type: 'button', events: [{ on: 'click', do: 'navigate', target: '/xrm' }] }, { events: [], typing: true })).toEqual({ id: 'b', type: 'button' });
    // An empty section stays one that takes parts.
    expect(changedPart({ id: 's', type: 'container', children: [] }, { props: { title_en: 'A' } })).toEqual({ id: 's', type: 'container', children: [], props: { title_en: 'A' } });
  });

  it('knows where records come from and what a part does', () => {
    expect(sourcesOf('kanban')).toEqual(['entity', 'view']);
    expect(sourcesOf('text')).toEqual([]);
    expect(sourceOf({ record: 'current' })).toBeNull();
    expect(sourceOf({ query: 'q' })).toEqual({ kind: 'query', key: 'q' });
    const load = { on: 'load', do: 'run_action', target: 'a' } as const;
    const press = { on: 'click', do: 'navigate', target: '/xrm' } as const;
    expect(eventsOf({ id: 'b', type: 'button', events: [load, press] })).toEqual({ main: press, others: [load] });
    expect(ownName({ id: 'b', type: 'button', props: { label_ar: 'اتصال' } }, 'en')).toBe('اتصال');
    expect(ownName({ id: 't', type: 'text', props: { text_en: ' Hello ' } }, 'ar')).toBe('Hello');
  });

  it('takes only addresses the server lets a page lead to', () => {
    for (const good of ['/xrm/my-work', '/p/-/portal-case/{id}']) expect(isAddress(good)).toBe(true);
    for (const bad of ['https://a.example', '//a.example', '/a/../b', 'my-work', `/${'a'.repeat(500)}`]) expect(isAddress(bad)).toBe(false);
  });
});

describe('what to look at before a page is published', () => {
  it('finds nothing wrong with a page that is finished', () => {
    expect(keys(page([
      { id: 'l', type: 'list', binding: { view: VIEW }, props: both('Deals') },
      { id: 'b', type: 'button', props: { label_en: 'New', label_ar: 'جديد' }, events: [{ on: 'click', do: 'navigate', target: '/xrm/entity/deal/form' }] },
      { id: 't', type: 'text', props: { text_en: 'Hello' } },
    ]))).toEqual([]);
  });

  it('names what keeps the server from taking it', () => {
    let deep: PageNode = { id: 'x', type: 'text' };
    for (let n = 0; n < MOST_LEVELS; n++) deep = { id: `s${n}`, type: 'container', children: [deep] };
    const where = Array.from({ length: 11 }, () => ({ field: 'name', op: 'eq', value: 'x' }));
    expect(keys(page([], { page_type: 'record' }))).toContainEqual(['error', 'noType', null]);
    const found = keys(page([
      deep,
      { id: 'l', type: 'list', binding: { entity: 'deal', related_by: 'account_ref' }, props: both('L') },
      { id: 'm', type: 'list', binding: { entity: 'deal', where }, props: both('M') },
      { id: 'b', type: 'button', props: { label_en: 'B', label_ar: 'B' }, events: [{ on: 'click', do: 'navigate', target: 'https://a.example' }] },
    ]));
    expect(found).toEqual([['error', 'tooDeep', 'x'], ['error', 'needsRecordPage', 'l'], ['error', 'tooManyConditions', 'm'], ['error', 'badAddress', 'b']]);
  });

  it('warns of what people would see as empty, broken or without a name', () => {
    expect(keys(page([], { title_en: '', title_ar: '' }))).toEqual([['warning', 'noTitle', null], ['warning', 'emptyPage', null]]);
    const doc = page([
      { id: 's', type: 'container', children: [] },
      { id: 'l', type: 'list' },
      { id: 'b', type: 'button', props: { label_en: 'Go', label_ar: 'اذهب' } },
      { id: 'c', type: 'custom', component: 'c1' },
      { id: 'v', type: 'list', binding: { view: VIEW }, props: both('V') },
    ]);
    const found = (what: string): Found => (what === 'component' ? 'waiting' : 'gone');
    expect(keys(doc, found)).toEqual([
      ['warning', 'emptySection', 's'], ['warning', 'noSource', 'l'], ['warning', 'noName', 'l'], ['warning', 'idle', 'b'], ['warning', 'waiting', 'c'], ['warning', 'gone', 'v'],
    ]);
  });

  it('says once how many titles one language lacks', () => {
    const doc = page([{ id: 'a', type: 'list', binding: { view: VIEW }, props: { title_en: 'A' } }, { id: 'b', type: 'list', binding: { view: VIEW }, props: { title_en: 'B' } }]);
    expect(checkPage(doc, there).map(({ key, node, count }) => [key, node?.id, count])).toEqual([['noArabic', 'a', 2]]);
    // The page itself counts too, and comes first.
    expect(checkPage({ ...doc, title_ar: '' }, there).map(({ key, node, count }) => [key, node, count])).toEqual([['noArabic', null, 3]]);
  });

  it('knows when a list is no longer linked to the record', () => {
    const doc = page([{ id: 'l', type: 'list', binding: { entity: 'deal', related_by: 'account_ref' }, props: both('L') }], { page_type: 'record', entity: 'e1' });
    expect(keys(doc, there, [{ entity: 'deal', field: 'account_ref' }])).toEqual([]);
    expect(keys(doc, there, [{ entity: 'deal', field: 'partner_ref' }])).toEqual([['warning', 'notLinked', 'l']]);
    // Nobody knows yet: nothing to say.
    expect(keys(doc, there, null)).toEqual([]);
  });

  // regression: a portal page could be published with parts that stay empty for every one of its people.
  it('says what a web portal cannot do', () => {
    expect(isOnPortal({ page_type: 'record', audience: 'portal' })).toBe(true);
    expect(isOnPortal({ page_type: 'record', audience: 'internal' })).toBe(false);
    expect(['x', true].map(value => worksOnPortal({ field: 'a', op: 'eq', value }))).toEqual([true, true]);
    expect([{ op: 'eq', value: '@me' }, { op: 'in', value: ['x'] }, { op: 'gt', value: 1 }, { op: 'is_null' }].map(one => worksOnPortal({ field: 'a', ...one }))).toEqual([false, false, false, false]);
    const doc = page([
      { id: 'v', type: 'list', binding: { view: VIEW }, props: both('V') },
      { id: 'w', type: 'list', binding: { entity: 'deal', where: [{ field: 'a', op: 'gt', value: 1 }] }, props: both('W') },
      { id: 'r', type: 'list', binding: { entity: 'deal' }, props: { ...both('R'), visible: { roles: ['Agent'] } } },
      { id: 'f', type: 'button', props: { label_en: 'F', label_ar: 'F' }, events: [{ on: 'click', do: 'start_flow', target: VIEW }] },
    ], { page_type: 'portal', audience: 'portal' });
    expect(keys(doc)).toEqual([['warning', 'notOnPortal', 'v'], ['warning', 'portalCondition', 'w'], ['warning', 'portalRoles', 'r'], ['warning', 'notOnPortal', 'f']]);
  });

  it('warns of a page that reads much when it opens', () => {
    const doc = page(Array.from({ length: MOST_READS + 1 }, (_, n) => ({ id: `l${n}`, type: 'list' as const, binding: { view: VIEW }, props: both(`${n}`) })));
    expect(checkPage(doc, there).map(({ key, count }) => [key, count])).toEqual([['manyReads', MOST_READS + 1]]);
    expect(partsOf(doc)).toHaveLength(MOST_READS + 2);
  });
});
