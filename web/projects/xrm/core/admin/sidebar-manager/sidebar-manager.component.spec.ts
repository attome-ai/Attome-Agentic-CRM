import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { SidebarManagerComponent } from './sidebar-manager.component';

const entry = (id: string, more: object = {}) => ({
  id, name: id, route: `/xrm/entity/${id}/list`, icon: 'las la-truck', color: null, parent_ref: null, display_order: 10, is_active: true, is_disabled: false, row_version: 3,
  module_key: null, privilege_ids: [], owner_layer: 'project', ...more,
});
const MENU = [
  entry('sales', { route: null, owner_layer: 'platform', display_order: 100 }), entry('quote', { parent_ref: 'sales', owner_layer: 'product' }),
  entry('visit', { parent_ref: 'sales', display_order: 20, privilege_ids: ['r1'] }), entry('trip', { parent_ref: 'sales', display_order: 30 }),
];

describe('SidebarManagerComponent', () => {
  const get = vi.fn((path: string) => of(
    path === '/api/v1/sidebar/admin' ? MENU
      : path === '/api/v1/sidebar/admin/privileges' ? [{ id: 'r1', key: 'visit.read', name: 'See visits' }]
        : path === '/api/v1/admin/license/modules' ? { enabled: true, modules: [{ name: 'sales', enabled: true }] } : []));
  const patch = vi.fn((path: string, body: object) => of({ ...entry(path.split('/').at(-1)!), ...body }));
  const post = vi.fn((_path: string, body: object) => of({ ...entry('new'), ...body }));

  beforeEach(() => {
    [get, patch, post].forEach(mock => mock.mockClear());
    TestBed.configureTestingModule({ imports: [SidebarManagerComponent], providers: pageProviders({ get, getAllPages: get, patch, post }) });
  });

  async function open() {
    const fixture = TestBed.createComponent(SidebarManagerComponent);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    const row = (id: string) => el.querySelector<HTMLElement>(`[data-entry="${id}"]`);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    row('sales')!.querySelector<HTMLButtonElement>('[data-toggle]')!.click();
    await settle();
    return { fixture, page: fixture.componentInstance, el, row, settle };
  }

  it('draws the menu as it stands, with real icons and a lock for what not everybody sees', async () => {
    const { el, row } = await open();
    expect([...el.querySelectorAll('[data-entry]')].map(one => one.getAttribute('data-entry'))).toEqual(['sales', 'quote', 'visit', 'trip']);
    expect(row('visit')!.querySelector('.la-truck')).not.toBeNull();
    expect(row('visit')!.textContent).toContain('See visits');
  });

  it('only says what an entry of an app does', async () => {
    const { el, row, settle } = await open();
    expect(row('quote')!.getAttribute('draggable')).toBeNull();
    expect(row('quote')!.querySelector('[data-up]')).toBeNull();
    row('quote')!.querySelector<HTMLButtonElement>('[data-open]')!.click();
    await settle();
    expect(el.querySelector('[data-testid="menu-name"]')!.matches(':disabled')).toBe(true);
    expect(el.querySelector('[data-testid="menu-save"]')).toBeNull();
  });

  it('moves an entry between two others', async () => {
    const { row, settle } = await open();
    row('trip')!.querySelector<HTMLButtonElement>('[data-up]')!.click();
    await settle();
    // Between "quote" (10) and "visit" (20).
    expect(patch).toHaveBeenCalledWith('/api/v1/sidebar/admin/trip', expect.objectContaining({ display_order: 15, parent_ref: 'sales', row_version: 3 }));
  });

  it('adds an entry for a list at the end of its area', async () => {
    const { page, settle } = await open();
    page.add('sales');
    await page.save();
    expect(page.panelProblem()).toBe('menuManager.needs');
    page['pickType']('invoice');
    await settle();
    await page.save();
    expect(post).toHaveBeenCalledWith('/api/v1/sidebar/admin', expect.objectContaining({
      route: '/xrm/entity/invoice/list', parent_ref: 'sales', display_order: 40, privilege_ids: [], is_active: true,
    }));
    expect(page.draft()).toBeNull();
    // The menu beside the page is read again.
    expect(get).toHaveBeenCalledWith('/api/v1/sidebar/get', expect.anything());
  });

  it('takes an entry out of the menu and leaves the rest of it as it was', async () => {
    const { row, settle } = await open();
    row('visit')!.querySelector<HTMLButtonElement>('[data-switch]')!.click();
    await settle();
    expect(patch).toHaveBeenCalledWith('/api/v1/sidebar/admin/visit', expect.objectContaining({ is_active: false, privilege_ids: ['r1'], display_order: 20 }));
    expect(row('visit')).toBeNull();
  });
});
