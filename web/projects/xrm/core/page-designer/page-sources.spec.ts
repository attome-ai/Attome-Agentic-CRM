import { TestBed } from '@angular/core/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { Wanted } from '@attome/xrm/canvas';
import { AdminService, BusinessRulesService, MenuService } from '@attome/xrm/core/admin/data';
import { QueryAdminService, ViewAdminService } from '@attome/xrm/core/query/data';
import { ModelService } from '@attome/xrm/model';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_MENU, menuProviders } from '../../testing/menu';
import { PageSources, opensRecord } from './page-sources';

const [CUSTOM, CASE] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const view = (id: string, name: string, more: object = {}) => ({ id, name, entity_name: 'deal', is_active: true, scope: 'system', ...more });

describe('what a page can name', () => {
  let sources: PageSources;
  const pages = [
    { id: CUSTOM, name: 'desk', title: 'Desk', title_ar: 'المكتب', page_type: 'custom', published: false, state: 'draft' },
    { id: CASE, name: 'portal-case', title: 'One case', page_type: 'record', entity: 'case', audience: 'portal', published: true, state: 'published' },
    { id: 'p3', name: 'portal-news', title: 'News', page_type: 'portal', audience: 'public', published: true, state: 'published' },
    { id: 'p4', name: 'deal-360', title: 'All about a deal', page_type: 'record', entity: 'deal', published: true, state: 'published' },
  ];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      PageSources,
      ...menuProviders(TEST_MENU, { getAllPages: vi.fn(() => of([
        { id: 'f1', name: 'Welcome', is_active: true, published_version: 2 }, { id: 'f2', name: 'Draft', is_active: true, published_version: null }, { id: 'f3', name: 'Old', is_active: false, published_version: 1 },
      ])) }),
      { provide: AdminService, useValue: { getSidebar: () => of(TEST_MENU), listEntities: () => of([
        { id: 'e1', logicalname: 'deal', name: 'Deal' }, { id: 'e2', logicalname: 'asset', name: 'Asset' }, { id: 'e3', logicalname: 'field_asset', name: 'Asset' },
      ]) } },
      { provide: ModelService, useValue: {
        all: (kind: string) => of(kind === 'page' ? pages : [{ id: 'c1', name: 'gauge', title: 'Credit gauge', published: true }, { id: 'c2', name: 'x', title: 'Later', published: false }]),
        actions: () => of({ items: [{ id: 'crm.lead.score', description: '', risk: 'low' }] }),
      } },
      { provide: ViewAdminService, useValue: { list: () => of([
        view('v1', 'Won deals'), view('v2', 'My own', { scope: 'personal' }), view('v3', 'Deals (Related)'), view('v4', 'Old', { is_active: false }), view('v5', 'All deals'),
      ]) } },
      { provide: QueryAdminService, useValue: { listQueries: () => of([{ id: 'q1', name: 'By stage', entity_logical_name: 'deal', is_active: true }]) } },
      { provide: BusinessRulesService, useValue: { staffRoles: () => of([]) } },
    ] });
    sources = TestBed.inject(PageSources);
    TestBed.inject(MenuService).load();
  });

  it('is read once somebody wants it', () => {
    const read = vi.fn(() => of([1]));
    const wanted = new Wanted(read, TestBed.inject(LangService));
    expect([wanted.all(), read.mock.calls.length]).toEqual([null, 0]);
    wanted.need();
    wanted.need();
    expect([wanted.all(), read.mock.calls.length]).toEqual([[1], 1]);
  });

  it('is asked for again after it failed', () => {
    const read = vi.fn(() => throwError(() => apiErrorOf(500, { error: 'internal', message: 'x' }, null)));
    const wanted = new Wanted(read, TestBed.inject(LangService));
    wanted.need();
    expect([wanted.all(), wanted.error()]).toEqual([null, 'words for the error']);
    wanted.need();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('is offered by name, without what a page cannot use', () => {
    (['entity', 'view', 'query', 'start_flow', 'run_action', 'component'] as const).forEach(what => sources.need(what));
    const labels = (what: keyof PageSources['choices']) => sources.choices[what]()?.map(({ label, note }) => (note ? `${label} (${note})` : label));
    expect(labels('entity')).toEqual(['Asset (asset)', 'Asset (field_asset)', 'Deal']);
    expect(labels('view')).toEqual(['All deals (deal)', 'Won deals (deal)']);
    expect(labels('query')).toEqual(['By stage (deal)']);
    expect(labels('start_flow')).toEqual(['Draft (pageDesigner.notPublished)', 'Welcome']);
    expect(labels('component')).toEqual(['Credit gauge']);
    // One that is used already keeps its name, though it is no longer offered.
    expect(sources.nameOf('view', 'v3')).toBe('Deals (Related)');
    expect(sources.nameOf('component', 'c2')).toBe('Later');
    expect(sources.typeOfView('v1')).toBe('deal');
  });

  it('is there, waiting or gone, once that is known', () => {
    expect(sources.found('view', 'v1')).toBe('unknown');
    (['view', 'start_flow', 'component', 'navigate'] as const).forEach(what => sources.need(what));
    expect(['v1', 'v4', 'v9'].map(id => sources.found('view', id))).toEqual(['there', 'gone', 'gone']);
    expect(['f1', 'f2', 'f3'].map(id => sources.found('start_flow', id))).toEqual(['there', 'waiting', 'gone']);
    expect(['store.cart', 'c1', 'c2', 'c9'].map(id => sources.found('component', id))).toEqual(['there', 'there', 'waiting', 'gone']);
    expect([`/xrm/pages/${CUSTOM}`, '/p/-/portal-case/{id}', '/p/-/nowhere', '/p/-/shop', '/xrm/my-work'].map(at => sources.found('navigate', at)))
      .toEqual(['waiting', 'there', 'gone', 'unknown', 'unknown']);
  });

  it('leads to the pages of the app, or to those of a web portal', () => {
    sources.need('navigate');
    const app = sources.addresses(false, 'deal').map(({ value }) => value);
    expect(app.slice(0, 2)).toEqual(['/xrm/pages/p4?entity=deal&record={id}', `/xrm/pages/${CUSTOM}`]);
    expect(app).toContain('/xrm/entity/account/list');
    expect(app.some(at => at.startsWith('/p/'))).toBe(false);
    expect(sources.addresses(true, null).map(({ value }) => value)).toEqual(['/p/-/portal-news', '/p/-/shop', '/p/-/community']);
    expect(sources.addresses(true, 'case').map(({ value }) => value)).toContain('/p/-/portal-case/{id}');
    expect(['/p/-/portal-news', '/p/-/shop', `/xrm/pages/${CUSTOM}`, '/xrm/entity/deal/form', '/xrm/entity/account/list', '/elsewhere'].map(at => sources.nameOf('navigate', at)))
      .toEqual(['News', 'shop.title', 'Desk', 'xrmForm.newOf deal', 'Accounts', '']);
  });

  it('knows when a row would open its own record anyway', () => {
    expect(opensRecord('/xrm/entity/deal/form?id={id}', 'deal')).toBe(true);
    expect(opensRecord('/xrm/entity/account/form?id={id}', 'deal')).toBe(false);
    expect(opensRecord('/xrm/entity/deal/form?id={id}', null)).toBe(false);
  });
});
