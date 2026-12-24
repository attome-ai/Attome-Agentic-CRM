import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { AdminService, AppContextService, BusinessRulesService, MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ViewAdminService } from '@attome/xrm/core/query/data';
import { ModelService } from '@attome/xrm/model';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_MENU, menuItem, menuProviders } from '../../../testing/menu';
import { AppDesignerComponent } from './app-designer.component';
import type { Navigation } from './app-doc';

const DESK = '11111111-1111-4111-8111-111111111111';
const DRAFT = '22222222-2222-4222-8222-222222222222';
const OPEN = '33333333-3333-4333-8333-333333333333';
const FORM = '44444444-4444-4444-8444-444444444444';
const DASHBOARD = '55555555-5555-4555-8555-555555555555';

const MENU: Navigation = {
  groups: [{ label: 'Desk', items: [{ label: 'Service desk', kind: 'page', target: DESK, roles: ['manager'] }, { label: 'Open tickets', kind: 'view', target: OPEN }] }],
  landing: [{ role: 'agent', item: 'Desk/Open tickets' }],
  settings: { name: 'Service', icon: 'las la-life-ring', languages: ['en'] },
};

@Component({ standalone: true, template: '' })
class NoPage {}

describe('AppDesignerComponent (A21-T3)', () => {
  let model: Record<string, ReturnType<typeof vi.fn>>;
  let used: ReturnType<typeof vi.fn>;
  const stored = (over: Record<string, unknown> = {}) => ({
    id: 'app-1', kind: 'navigation', name: 'service', owner_layer: 'product', version_no: 3, kind_schema_version: 1, state: 'published', content_hash: 'h1', doc: structuredClone(MENU), ...over,
  });

  beforeEach(() => {
    localStorage.clear();
    model = {
      object: vi.fn(() => of(stored())),
      all: vi.fn((kind: string) => of(kind === 'page' ? [
        { id: DESK, kind, name: 'service-desk', title: 'Service desk', title_ar: 'مكتب الخدمة', state: 'published', published: true, page_type: 'workspace' },
        { id: DRAFT, kind, name: 'parts', title: 'Parts', state: 'draft', published: false, page_type: 'custom' },
        { id: 'p3', kind, name: 'portal-home', title: 'Portal', state: 'published', published: true, page_type: 'portal' },
      ] : [{ id: FORM, kind, name: 'Short ticket', entity: 'service_ticket', state: 'published', published: true }])),
      menuUsage: vi.fn(() => of({ items: [{ item: 'Desk/Open tickets', opens: 1204 }], total: 1 })),
      saveDraft: vi.fn(() => of({ id: 'app-1', version_no: 4, content_hash: 'h2', issues: [] })),
      publish: vi.fn(() => of({ id: 'app-1', version_no: 4 })),
    };
    used = vi.fn();
    const menu = [...TEST_MENU.slice(0, 3), menuItem('Work', '', [menuItem('Dispatch board', '/xrm/service/dispatch')]), TEST_MENU[3]];
    TestBed.configureTestingModule({
      imports: [AppDesignerComponent, NoPage],
      providers: [
        ...menuProviders(menu),
        { provide: AdminService, useValue: { getSidebar: () => of(menu), listEntities: () => of([{ id: 'e1', logicalname: 'service_ticket', name: 'Service ticket' }]) } },
        { provide: ModelService, useValue: model },
        { provide: ViewAdminService, useValue: { list: () => of([
          { id: OPEN, name: 'Open tickets', entity_name: 'service_ticket', is_active: true, scope: 'system' },
          { id: 'v2', name: 'My own', entity_name: 'service_ticket', is_active: true, scope: 'personal' },
          { id: 'v3', name: 'Tickets (Related)', entity_name: 'service_ticket', is_active: true, scope: 'system' },
          { id: 'v4', name: 'Old', entity_name: 'service_ticket', is_active: false, scope: 'system' },
        ]) } },
        { provide: EntityService, useValue: { list: () => of({ data: [{ id: DASHBOARD, data: { name: 'Service today', name_ar: 'الخدمة اليوم', lifecycle_status: 'draft' } }], meta: {} }) } },
        { provide: BusinessRulesService, useValue: { staffRoles: () => of([{ id: 'agent', name: 'Service Agent' }, { id: 'manager', name: 'Service Manager' }]) } },
        { provide: AppContextService, useValue: { changed: used } },
      ],
    });
  });

  function render(id = 'app-1') {
    const fixture = TestBed.createComponent(AppDesignerComponent);
    fixture.componentRef.setInput('id', id);
    const draw = () => { fixture.detectChanges(); TestBed.tick(); fixture.detectChanges(); };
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
    const entry = (at: number) => { [...root.querySelectorAll<HTMLElement>('[data-path]')].filter(({ dataset }) => /(\/children\/\d+){2}$/.test(dataset['path']!))[at].click(); draw(); };
    const tools = () => [...root.querySelectorAll('[data-add]')].map(tool => tool.getAttribute('data-add'));
    const checks = () => [...root.querySelectorAll('[data-check]')].map(check => check.getAttribute('data-check'));
    return { page: fixture.componentInstance, root, draw, one, press, choose, write, entry, tools, checks };
  }
  /** What the last save sent, by path. */
  const sent = () => Object.fromEntries((model['saveDraft'].mock.lastCall![4] as { path: string; value: unknown }[]).map(({ path, value }) => [path, value]));

  it('draws the menu as people have it: under Home, with what is limited marked', () => {
    const { root, one } = render();
    expect(one('.ad-title').textContent).toContain('Service');
    expect([...root.querySelectorAll('.ad-area')].map(area => area.textContent?.trim())).toEqual(['Home', 'Desk']);
    const [desk, open] = root.querySelectorAll('.ad-entry');
    expect(desk.textContent).toContain('appDesigner.onlyFor Service Manager');
    expect(open.textContent).toContain('appDesigner.startFor Service Agent');
    expect(root.querySelector('[data-testid="app-checks"] li')).toBeNull();
  });

  // regression: pages were offered by their computer names, and dashboards from an address that does not exist.
  it('offers what there is to open by its real name', () => {
    const { root, choose, tools } = render();
    expect(tools()).toEqual(['group', 'link', DESK, DRAFT, '/xrm/dashboard', '/xrm/service/dispatch', '/xrm/admin/console']);
    expect(root.textContent).toContain('Dispatch board');
    expect(root.querySelector('[data-add="p3"]')).toBeNull();
    choose('[data-testid="app-add-kind"]', 'list');
    expect(tools()).toEqual(['group', 'link', OPEN]);
    choose('[data-testid="app-add-kind"]', 'new');
    expect(tools()).toEqual(['group', 'link', 'service_ticket']);
    choose('[data-testid="app-add-kind"]', 'dashboard');
    expect(root.querySelector(`[data-add="${DASHBOARD}"]`)?.textContent).toContain('Service today');
  });

  it('adds an entry to the group in use, and saves the whole menu against its version', () => {
    const { entry, press, one, checks } = render();
    entry(0);
    press('[data-add="/xrm/service/dispatch"]');
    expect(one('[data-testid="designer-status"]').textContent).toContain('canvas.unsaved');
    press('[data-testid="designer-save"]');
    expect(checks()).toEqual([]);
    expect(model['saveDraft'].mock.calls[0].slice(0, 4)).toEqual(['navigation', 'app-1', 'h1', null]);
    expect(sent()).toEqual({
      '/groups': [{ label: 'Desk', items: [...MENU.groups[0].items.slice(0, 1), { label: 'Dispatch board', kind: 'url', url: '/xrm/service/dispatch' }, MENU.groups[0].items[1]] }],
      '/landing': MENU.landing, '/settings': MENU.settings,
    });
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('lets an entry open something else, and keeps who sees it', () => {
    const { entry, choose, one, press, root, draw } = render();
    entry(0);
    expect(one<HTMLSelectElement>('[data-testid="entry-opens"]').value).toBe('page');
    choose('[data-testid="entry-opens"]', 'list');
    // Nothing has changed until it is known which list.
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
    const box = one<HTMLInputElement>('[data-testid="entry-thing"]');
    box.dispatchEvent(new Event('focus'));
    box.value = 'Open';
    box.dispatchEvent(new Event('input'));
    draw();
    root.ownerDocument.querySelector<HTMLElement>('[role="option"]')?.click();
    draw();
    press('[data-testid="designer-save"]');
    expect((sent()['/groups'] as Navigation['groups'])[0].items[0]).toEqual({ label: 'Service desk', kind: 'view', target: OPEN, roles: ['manager'] });
  });

  it('says how often an entry was opened, and who sees it', () => {
    const { entry, root, one, press } = render();
    entry(1);
    expect(one('[data-testid="entry-used"]').textContent).toBe('appDesigner.used 1204 1,204 30');
    expect(root.textContent).toContain('appDesigner.everybody');
    entry(0);
    expect(one('[data-testid="entry-roles"]').textContent).toContain('Service Manager');
    press('[data-testid="entry-roles"] .chip-remove');
    press('[data-testid="designer-save"]');
    expect((sent()['/groups'] as Navigation['groups'])[0].items[0]).toEqual({ label: 'Service desk', kind: 'page', target: DESK });
  });

  // regression: a renamed entry was no longer the page its role starts on.
  it('keeps a role\'s first page through a new name, and changes it', () => {
    const { entry, write, press, choose, root, page } = render();
    entry(1);
    write('[data-prop="label"]', 'Waiting');
    press('[data-testid="designer-save"]');
    expect(sent()['/landing']).toEqual([{ role: 'agent', item: 'Desk/Waiting' }]);
    press('.ad-title');
    const first = page.current()!.root.children![0].children![0].id;
    choose('[data-start="agent"] select', first);
    press('[data-testid="designer-save"]');
    expect(sent()['/landing']).toEqual([{ role: 'agent', item: 'Desk/Service desk' }]);
    press('[data-start="agent"] button');
    expect(root.querySelector('[data-start]')).toBeNull();
    press('[data-testid="designer-save"]');
    expect(model['saveDraft'].mock.lastCall![4]).toContainEqual({ op: 'remove', path: '/landing' });
  });

  it('shows the menu as a role sees it', () => {
    const { press, choose, one } = render();
    press('[data-testid="designer-preview"]');
    const seen = () => [...one('[data-testid="app-preview"]').querySelectorAll('.ad-entry')].map(each => each.textContent?.trim());
    expect(seen()).toEqual(['Service desk', 'Open tickets']);
    choose('[data-testid="app-see-as"]', 'agent');
    expect(seen()).toEqual(['Open tickets']);
    expect(one('[data-testid="app-preview"] .ad-open').textContent).toContain('Open tickets');
  });

  it('starts a new app with its first entry in a group, and tells people where to find it', () => {
    const { write, press, one, root, checks, page } = render('new');
    expect(model['object']).not.toHaveBeenCalled();
    expect(checks()).toEqual(['noName', 'empty']);
    write('[data-testid="app-name"]', 'Workshop');
    press(`[data-add="${DESK}"]`);
    press('[data-testid="designer-publish"]');
    const [kind, id, hash, name, commands] = model['saveDraft'].mock.calls[0];
    expect([kind, hash, name]).toEqual(['navigation', '', 'Workshop']);
    expect(commands).toEqual([
      { op: 'set', path: '/groups', value: [{ label: 'appDesigner.newGroup', items: [{ label: 'Service desk', kind: 'page', target: DESK }] }] },
      { op: 'set', path: '/settings', value: { name: 'Workshop' } },
    ]);
    expect(model['publish']).toHaveBeenCalledWith('navigation', id);
    expect(root.textContent).toContain('appDesigner.published');
    expect(used).toHaveBeenCalledOnce();
    expect(one('.ad-title').textContent).toContain('Workshop');
    expect(page.current()?.root.children).toHaveLength(1);
  });

  // negative: a menu the server would refuse is not sent, and the entry at fault is chosen.
  it('does not send an entry that opens nothing', () => {
    const { press, root, one, checks } = render();
    press('[data-add="link"]');
    expect(checks()).toContain('nothing');
    press('.ad-title');
    press('[data-testid="designer-publish"]');
    expect(model['saveDraft']).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('canvas.fixFirst');
    expect(one('[data-testid="entry-address"]')).toBeTruthy();
  });

  it('says that what an entry opened is gone, and what is not published yet', () => {
    model['object'].mockReturnValue(of(stored({ doc: { groups: [{ label: 'Desk', items: [
      { label: 'Old page', kind: 'page', target: '99999999-9999-4999-8999-999999999999' }, { label: 'Parts', kind: 'page', target: DRAFT },
      { label: 'New ticket', kind: 'form', target: FORM }, { label: 'Today', kind: 'dashboard', target: DASHBOARD }, { label: 'Flow', kind: 'flow', target: FORM },
    ] }] } })));
    const { checks, entry, one, root } = render();
    expect(checks()).toEqual(['gone', 'waiting', 'waiting', 'gone']);
    entry(2);
    expect(one<HTMLSelectElement>('[data-testid="entry-opens"]').value).toBe('new');
    expect(one<HTMLInputElement>('[data-testid="entry-thing"]').value).toContain('service_ticket');
    entry(0);
    expect(root.querySelector('.field-error')?.textContent).toContain('appDesigner.isGone');
  });

  it('keeps a pack\'s own name for an app that is called something else here', () => {
    const { write, press } = render();
    write('[data-testid="app-name"]', 'Help desk');
    press('[data-testid="designer-save"]');
    expect(model['saveDraft'].mock.calls[0][3]).toBeNull();
    expect(sent()['/settings']).toEqual({ ...MENU.settings, name: 'Help desk' });
  });

  it('says when the app does not exist, and when it cannot be read', () => {
    model['object'].mockReturnValue(throwError(() => ({ status: 404 })));
    expect(render('gone').root.textContent).toContain('appDesigner.noApp');
    model['object'].mockReturnValue(throwError(() => ({ status: 500 })));
    expect(render('broken').root.textContent).toContain('words for the error');
    expect(TestBed.inject(MenuService).app()).toBeNull();
  });
});
