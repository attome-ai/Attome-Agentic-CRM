import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { UnsavedWork, apiErrorOf } from '@attome/base';
import { AdminService, BusinessRulesService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { PageDataService, type PageDoc, type PageNode, type PageRows } from '@attome/xrm/core/page-runtime';
import { QueryAdminService, ViewAdminService } from '@attome/xrm/core/query/data';
import { ModelService } from '@attome/xrm/model';
import { NEVER, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testChoice, testColumn, testField, testLink } from '../../testing/list';
import { TEST_MENU, menuProviders } from '../../testing/menu';
import { PageDesignerComponent } from './page-designer.component';

const PAGE_ID = '11111111-1111-4111-8111-111111111111';
const VIEW = '22222222-2222-4222-8222-222222222222';
const FLOW = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = 'e1111111-1111-4111-8111-111111111111';

const DEAL = {
  id: 'e2', name: 'Deal', plural_name: 'Deals', relationships: [], primary_name_attribute: 'name',
  fields: [testField('name', 'text', { display_name: 'Deal' }), testChoice('stage', ['in_talks', 'won']), testField('amount', 'number', { display_name: 'Worth' }), testLink('account_ref', 'account')],
};
const ACCOUNT_TYPE = { id: ACCOUNT, name: 'Account', plural_name: 'Accounts', relationships: [], primary_name_attribute: 'name', fields: [testField('name', 'text', { display_name: 'Company' })] };
const DEALS: PageRows = {
  entity: 'deal', kind: 'list', total: 1, filters: [],
  columns: [testColumn('name'), testColumn('stage', 'choice'), testColumn('amount', 'number')],
  records: [{ id: 'd1', name: 'Cooling', stage: 'in_talks', amount: 1200 }],
};
const words = (title: string) => ({ title_en: title, title_ar: title });
const HOME: PageDoc = {
  page_type: 'custom', title_en: 'Desk', title_ar: 'المكتب', description_en: 'What to do today', description_ar: 'عمل اليوم',
  root: { id: 'main', type: 'container', children: [
    { id: 'deals', type: 'list', binding: { entity: 'deal' }, props: words('My deals') },
    { id: 'more', type: 'tabs', props: words('More'), children: [{ id: 'one', type: 'container', props: words('First'), children: [] }, { id: 'two', type: 'container', props: words('Second'), children: [] }] },
  ] },
};
const CUSTOMER: PageDoc = { page_type: 'record', entity: ACCOUNT, title_en: 'Customer', title_ar: 'العميل', root: { id: 'main', type: 'container', children: [] } };
const PORTAL: PageDoc = { page_type: 'portal', audience: 'portal', title_en: 'Cases', title_ar: 'الحالات', root: { id: 'main', type: 'container', children: [{ id: 't', type: 'text', props: { text_en: 'Hi' } }] } };

describe('PageDesignerComponent (T2-T3)', () => {
  let model: Record<string, ReturnType<typeof vi.fn>>;
  let data: Record<string, unknown> & { rows: ReturnType<typeof vi.fn>; startFlow: ReturnType<typeof vi.fn> };
  let doc: PageDoc;
  let about: Record<string, unknown>;

  beforeEach(() => {
    [doc, about] = [HOME, {}];
    model = {
      object: vi.fn(() => of({ id: PAGE_ID, kind: 'page', name: 'desk', owner_layer: 'customer', version_no: 3, state: 'published', content_hash: 'h1', doc: structuredClone(doc), ...about })),
      all: vi.fn((kind: string) => of(kind === 'page' ? [
        { id: PAGE_ID, kind, name: 'desk', title: 'Desk', page_type: 'custom', state: 'draft', published: true },
        { id: 'p2', kind, name: 'portal-case', title: 'One case', page_type: 'record', entity: 'case', audience: 'portal', state: 'published', published: true },
      ] : [{ id: 'c1', kind, name: 'gauge', title: 'Credit gauge', state: 'published', published: true }])),
      actions: vi.fn(() => of({ items: [{ id: 'crm.lead.score', description: '', risk: 'low' }] })),
      saveDraft: vi.fn(() => of({ version_no: 4, content_hash: 'h2', issues: [] })),
      publish: vi.fn(() => of({ id: PAGE_ID, version_no: 4 })),
    };
    data = {
      inApp: true, rows: vi.fn(() => of(DEALS)), record: vi.fn(() => of({ id: 'a1', data: { name: 'Najd' } })), startFlow: vi.fn(() => of({})), runAction: vi.fn(() => of({})),
      schema: (entity: string) => of(entity === 'account' ? ACCOUNT_TYPE : DEAL), myRoles: () => of(['Agent']), component: () => NEVER, route: (target: string) => target,
    };
    TestBed.configureTestingModule({
      imports: [PageDesignerComponent],
      providers: [
        ...menuProviders(TEST_MENU, { getAllPages: vi.fn(() => of([{ id: FLOW, name: 'Welcome', is_active: true, published_version: 2 }])) }),
        { provide: AdminService, useValue: {
          getSidebar: () => of(TEST_MENU), listEntities: () => of([{ id: ACCOUNT, logicalname: 'account', name: 'Account' }, { id: 'e2', logicalname: 'deal', name: 'Deal' }]),
          getEntity: () => of({ id: ACCOUNT, logicalname: 'account', name: 'Account', referenced_by: [{ entity: 'deal', entity_name: 'Deal', attribute: 'account_ref', attribute_name: 'Customer', attribute_id: 'f1', entity_id: 'e2' }] }),
        } },
        { provide: ModelService, useValue: model },
        { provide: PageDataService, useValue: data },
        { provide: ViewAdminService, useValue: { list: () => of([{ id: VIEW, name: 'Won deals', entity_name: 'deal', is_active: true, scope: 'system' }]) } },
        { provide: QueryAdminService, useValue: { listQueries: () => of([]) } },
        { provide: BusinessRulesService, useValue: { staffRoles: () => of([{ id: 'r1', name: 'Agent' }, { id: 'r2', name: 'Manager' }]) } },
        { provide: EntityService, useValue: { list: vi.fn(() => of({ data: [{ id: 'a1', data: { name: 'Najd' } }], meta: {} })), getSchema: () => of(DEAL) } },
      ],
    });
  });

  function render(id = PAGE_ID, more: Record<string, string> = {}) {
    const fixture = TestBed.createComponent(PageDesignerComponent);
    fixture.componentRef.setInput('id', id);
    for (const [name, value] of Object.entries(more)) fixture.componentRef.setInput(name, value);
    const draw = () => { for (let n = 0; n < 3; n++) { fixture.detectChanges(); TestBed.tick(); } fixture.detectChanges(); };
    draw();
    const root: HTMLElement = fixture.nativeElement;
    const one = <T extends HTMLElement>(selector: string): T => {
      const found = root.querySelector<T>(selector);
      if (!found) throw new Error(`no ${selector}`);
      return found;
    };
    const press = (selector: string) => { one(selector).click(); draw(); };
    const choose = (selector: string, value: string) => { const box = one<HTMLSelectElement>(selector); box.value = value; box.dispatchEvent(new Event('change')); draw(); };
    const write = (selector: string, value: string) => { const box = one<HTMLInputElement>(selector); box.value = value; box.dispatchEvent(new Event('input')); draw(); };
    /** Finds something in a box that narrows as one types, and takes it. */
    const find = (testId: string, value: string) => { press(`[data-testid="${testId}"]`); press(`[role="option"][data-value="${value}"]`); };
    const pick = (path: string) => press(`[data-path="${path}"]`);
    const checks = () => [...root.querySelectorAll('[data-check]')].map(check => check.getAttribute('data-check'));
    const page = () => fixture.componentInstance.current()!;
    const part = (at: number): PageNode => page().root.children![at];
    return { designer: fixture.componentInstance, root, draw, one, press, choose, write, find, pick, checks, page, part };
  }
  /** What the last save sent. */
  const sent = () => model['saveDraft'].mock.lastCall![4] as { op: string; path: string; value?: unknown }[];

  it('draws the page as people see it, with the records it shows', () => {
    const { one, root, checks } = render();
    expect(one('[data-path="/root/children/0"]').textContent).toContain('Cooling');
    expect(one('[data-testid="canvas-tree"]').textContent).toContain('My deals');
    expect([...root.querySelectorAll('[data-tab]')].map(tab => tab.textContent)).toEqual(['First', 'Second']);
    expect(one('base-page-header').textContent).toContain('What to do today');
    expect(checks()).toEqual(['emptySection', 'emptySection']);
  });

  it('offers what can be added by what it is for', () => {
    const { root } = render();
    const group = (key: string) => [...root.querySelectorAll(`[data-palette="${key}"] [data-add]`)].map(tool => tool.getAttribute('data-add'));
    expect(group('layout')).toEqual(['container', 'row', 'tabs', 'text', 'button']);
    // Details need a record, and this page is not about one.
    expect(group('records')).toEqual(['list', 'metric', 'chart', 'kanban', 'map', 'timeline']);
    expect(root.querySelector('[data-palette="own"]')?.textContent).toContain('Credit gauge');
  });

  it('puts a new part into the tab that is open, and saves only what changed', () => {
    const { press, pick, page } = render();
    pick('/root/children/1');
    press('[data-tab="two"]');
    press('[data-add="text"]');
    expect(page().root.children![1].children![1].children).toEqual([{ id: 'text_1', type: 'text' }]);
    press('[data-testid="designer-save"]');
    expect(model['saveDraft'].mock.lastCall!.slice(0, 4)).toEqual(['page', PAGE_ID, 'h1', null]);
    expect(sent()).toEqual([{ op: 'add', path: '/root/children/1/children/1/children/0', value: { id: 'text_1', type: 'text' } }]);
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  // regression: with nothing chosen, a new part went into a tab nobody saw.
  it('puts a new part at the end of the page while nothing is chosen', () => {
    const { press, page } = render();
    press('[data-add="text"]');
    expect(page().root.children!.map(({ id }) => id)).toEqual(['deals', 'more', 'text_1']);
  });

  it('adds a tab, and follows a choice into the tab it is in', () => {
    const { press, page, one, designer, draw } = render();
    press('[data-testid="page-add-tab"]');
    expect(page().root.children![1].children!.map(({ id }) => id)).toEqual(['one', 'two', 'container_1']);
    expect(one('[data-tab="container_1"]').getAttribute('aria-selected')).toBe('true');
    designer['canvas']()!.select('/root/children/1/children/0');
    draw();
    expect(one('[data-tab="one"]').getAttribute('aria-selected')).toBe('true');
  });

  // regression: a list was told what to show by the id of a view, typed in by hand.
  it('lets a list show a view by its name, and calls the list after it', () => {
    const { press, choose, find, part, checks, root } = render();
    press('[data-add="list"]');
    expect(checks()).toContain('noSource');
    choose('[data-testid="part-from"]', 'view');
    // Nothing has changed until it is known which view.
    expect(part(2)).toEqual({ id: 'list_1', type: 'list' });
    find('part-source', VIEW);
    expect(part(2)).toEqual({ id: 'list_1', type: 'list', binding: { view: VIEW }, props: { title_en: 'Won deals' } });
    expect(checks()).not.toContain('noSource');
    expect(root.querySelector('[data-path="/root/children/2"]')?.textContent).toContain('Cooling');
  });

  it('chooses and orders the columns of a list', () => {
    const { pick, find, press, part, root } = render();
    pick('/root/children/0');
    expect(root.textContent).toContain('pageDesigner.usual');
    find('part-field', 'amount');
    find('part-field', 'name');
    press('[data-chosen="name"] [data-up]');
    expect(part(0).props).toEqual({ ...words('My deals'), fields: ['name', 'amount'] });
  });

  it('narrows a list, and lets a row open something else', () => {
    const { pick, part, choose, find, designer, draw } = render();
    pick('/root/children/0');
    designer['change']({ binding: { entity: 'deal', where: [{ field: 'stage', op: 'eq', value: 'won' }] }, typing: true });
    draw();
    expect(part(0).binding).toEqual({ entity: 'deal', where: [{ field: 'stage', op: 'eq', value: 'won' }] });
    expect(data.rows.mock.calls.some(([binding]) => binding.where?.length === 1)).toBe(true);
    choose('[data-testid="part-does"]', 'start_flow');
    expect(part(0).events).toBeUndefined();
    find('part-target', FLOW);
    expect(part(0).events).toEqual([{ on: 'select', do: 'start_flow', target: FLOW }]);
    // Each row then has a button, which needs words.
    expect(designer['partFields']().map(({ key }) => key)).toContain('label_en');
    choose('[data-testid="part-does"]', '');
    expect(part(0)).not.toHaveProperty('events');
  });

  it('says that a row opens its record, however that was written', () => {
    doc = { ...HOME, root: { id: 'main', type: 'container', children: [{ ...HOME.root.children![0], events: [{ on: 'select', do: 'navigate', target: '/xrm/entity/deal/form?id={id}' }] }] } };
    const { pick, one, root } = render();
    pick('/root/children/0');
    expect(one<HTMLSelectElement>('[data-testid="part-does"]').value).toBe('');
    expect(root.querySelector('[data-testid="part-target"]')).toBeNull();
  });

  it('keeps a part for a role by its name, and for some screens', () => {
    const { pick, find, press, part, one, root } = render();
    pick('/root/children/0');
    find('part-role', 'Manager');
    expect(one('[data-testid="part-roles"]').textContent).toContain('Manager');
    press('[data-screen="phone"]');
    expect(part(0).props?.visible).toEqual({ roles: ['Manager'], devices: ['desktop', 'tablet'] });
    expect(one('.pd-only').textContent).toContain('pageDesigner.only.roles Manager');
    // It is still there to work on, though the person designing it is no manager.
    expect(one('[data-path="/root/children/0"]').textContent).toContain('Cooling');
    press('[data-testid="part-roles"] .chip-remove');
    press('[data-screen="phone"]');
    expect(part(0).props).toEqual(words('My deals'));
    expect(root.querySelector('.pd-only')).toBeNull();
  });

  it('changes what a page is for in one step', () => {
    const { choose, press, page, checks, one } = render();
    choose('[data-testid="page-use"]', 'portal');
    expect(page()).toMatchObject({ page_type: 'portal', audience: 'portal' });
    expect(one('[data-testid="page-name"]')).toBeTruthy();
    choose('[data-testid="page-use"]', 'record');
    expect(page()).not.toHaveProperty('audience');
    expect(checks()).toContain('noType');
    press('[data-testid="canvas-undo"]');
    press('[data-testid="canvas-undo"]');
    expect(page()).toEqual(HOME);
  });

  describe('on the page of a record', () => {
    beforeEach(() => { doc = CUSTOMER; });

    it('is drawn with the record that changed last, and lists what is linked to it', () => {
      const { press, find, part, page, choose, one } = render();
      expect(TestBed.inject(EntityService).list).toHaveBeenCalledWith('account', { limit: 1, sorts: [{ field: 'modified_at', dir: 'desc' }] });
      expect(one('base-page-header').textContent).toContain('name of a1');
      press('[data-add="form"]');
      expect(part(0)).toEqual({ id: 'form_1', type: 'form', binding: { record: 'current' } });
      press('[data-path="/root"]');
      press('[data-add="list"]');
      find('part-source', 'deal');
      expect(part(1).binding).toEqual({ entity: 'deal', related_by: 'account_ref' });
      expect(data.rows.mock.calls.some(([binding, record]) => binding.related_by === 'account_ref' && record === 'a1')).toBe(true);
      choose('[data-testid="part-related"]', '');
      expect(page().root.children![1].binding).toEqual({ entity: 'deal' });
    });

    it('can be the page its records lead to', () => {
      const { press, page } = render();
      press('[data-testid="page-default"]');
      expect(page().default).toBe(true);
      press('[data-testid="page-default"]');
      expect(page()).not.toHaveProperty('default');
    });
  });

  describe('a new page', () => {
    it('is named after its title, saved whole, and then has an address of its own', () => {
      const { write, press, designer, checks } = render('new', { use: 'custom' });
      expect(model['object']).not.toHaveBeenCalled();
      expect(checks()).toEqual(['noTitle', 'emptyPage']);
      write('[data-page="title_en"]', 'Desk');
      const replaced = vi.spyOn(TestBed.inject(Location), 'replaceState');
      press('[data-testid="designer-save"]');
      const [kind, id, hash, name] = model['saveDraft'].mock.lastCall!;
      expect([kind, hash, name]).toEqual(['page', '', 'desk-2']);
      expect(sent().map(({ path }) => path)).toEqual(['/page_type', '/title_en', '/title_ar', '/root']);
      expect(replaced).toHaveBeenCalledWith(`/xrm/admin/pages/${id}/design`);
      expect(designer['dirty']()).toBe(false);
    });

    it('for a web portal says who can open it, and has a name that can stand in an address', () => {
      const { choose, write, one, root, press, page } = render('new', { use: 'portal' });
      expect(page().audience).toBe('portal');
      choose('[data-testid="page-audience"]', 'public');
      expect(page().audience).toBe('public');
      write('[data-page="title_en"]', 'Login');
      // The portal's own places keep their names.
      expect(one<HTMLInputElement>('[data-testid="page-name"]').value).toBe('login-2');
      write('[data-testid="page-name"]', 'My Cases');
      expect(root.textContent).toContain('pageDesigner.badName');
      press('[data-testid="designer-save"]');
      expect(model['saveDraft']).not.toHaveBeenCalled();
      write('[data-testid="page-name"]', 'login');
      expect(root.textContent).toContain('pageDesigner.nameKept');
      write('[data-testid="page-name"]', 'my-cases');
      press('[data-testid="designer-save"]');
      expect(model['saveDraft'].mock.lastCall![3]).toBe('my-cases');
      // People of a portal hold no roles, and what is only for the app is not offered.
      expect(root.querySelector('[data-palette="own"]')).toBeNull();
      expect(root.querySelector('[data-palette="shop"]')?.textContent).toContain('pageDesigner.shop.basket');
    });
  });

  it('leaves the name of a page that came with an app alone', () => {
    [doc, about] = [PORTAL, { name: 'portal-cases', owner_layer: 'product' }];
    const { one, press, write } = render();
    expect(one<HTMLInputElement>('[data-testid="page-name"]').readOnly).toBe(true);
    write('[data-page="title_en"]', 'Your cases');
    press('[data-testid="designer-save"]');
    expect(model['saveDraft'].mock.lastCall![3]).toBeNull();
  });

  it('saves before it publishes, and stops at the first thing that is wrong', () => {
    const { press, write, choose, one, find, root, part } = render();
    write('[data-page="title_en"]', 'My desk');
    press('[data-testid="designer-publish"]');
    expect(model['saveDraft']).toHaveBeenCalledTimes(1);
    expect(model['publish']).toHaveBeenCalledWith('page', PAGE_ID);
    expect(root.textContent).toContain('pageDesigner.published');
    press('[data-add="button"]');
    choose('[data-testid="part-does"]', 'navigate');
    find('part-target', '/xrm/entity/account/list');
    expect(part(2).events).toEqual([{ on: 'click', do: 'navigate', target: '/xrm/entity/account/list' }]);
    const box = one<HTMLInputElement>('[data-testid="part-target"]');
    box.click();
    box.value = 'https://a.example';
    box.dispatchEvent(new Event('input'));
    box.dispatchEvent(new Event('blur'));
    TestBed.tick();
    press('[data-testid="designer-publish"]');
    expect(model['publish']).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('canvas.fixFirst');
    expect(root.querySelector('[data-check="badAddress"]')).not.toBeNull();
  });

  // regression: the preview could start a flow, and roles had to be typed in with commas.
  it('shows the page to a role, and starts nothing', async () => {
    doc = { ...HOME, root: { id: 'main', type: 'container', children: [
      { id: 'go', type: 'button', props: { label_en: 'Go', visible: { roles: ['Manager'] } }, events: [{ on: 'click', do: 'start_flow', target: FLOW }] },
    ] } };
    const { press, choose, root, draw } = render();
    press('[data-testid="designer-preview"]');
    await Promise.resolve();
    draw();
    const go = () => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="page-preview"] button')].find(button => button.textContent?.trim() === 'Go');
    expect(go()).toBeUndefined();
    choose('[data-testid="page-see-as"]', 'Manager');
    go()!.click();
    draw();
    expect(data.startFlow).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="page-preview"]')?.textContent).toContain('pageRuntime.still');
  });

  it('says when somebody else saved it first, and when there is no such page', () => {
    const { write, press, root } = render();
    model['saveDraft'].mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'x' }, null)));
    write('[data-page="title_en"]', 'Mine');
    press('[data-testid="designer-save"]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('canvas.conflict');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    model['object'].mockReturnValueOnce(throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null)));
    expect(render('gone').root.textContent).toContain('pageDesigner.noPageHere');
  });
});
