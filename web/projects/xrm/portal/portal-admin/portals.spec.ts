import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { AdminService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RightConditionsComponent } from '@attome/xrm/core/entity/list';
import { FieldPickerComponent, FieldsPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { type AdminPageOptions, adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { NewPortalComponent, addressFrom } from './new-portal.component';
import { PortalAccountsComponent } from './portal-accounts.component';
import { PortalErasureComponent } from './portal-erasure.component';
import { PortalPeopleComponent } from './portal-people.component';
import { PortalRightComponent } from './portal-right.component';
import { PortalRolesComponent } from './portal-roles.component';
import { PortalSettingsComponent } from './portal-settings.component';
import { PortalComponent } from './portal.component';
import { PortalsComponent } from './portals.component';
import type { AccountPolicy, Portal, PortalPerson, RoleView, StoredRight } from './portals.service';

const ROOT = '/api/v1/admin/webportals';
const PORTAL: Portal = { id: 'p1', name: 'Customers', description: 'Orders and invoices', keyword: 'customers', portal_type: 'authenticated', is_enabled: false, owning_team_ref: 't1', mfa_policy: 'optional', row_version: 3 };
const person = (over: Partial<PortalPerson> = {}): PortalPerson => ({ id: 'x1', name: 'Sara', email: 'sara@example.com', username: null, status: 'active', role_id: 'r1', row_version: 0, ...over });
const right = (over: Partial<StoredRight> = {}): StoredRight => ({
  entity: 'sales_order', can_read: true, can_create: false, can_update: false, can_delete: false, conditions: [{ field: 'account_ref', operator: 'eq', value_ref: '@portal_user.account_ref' }],
  fields: [{ field: 'number', can_read: true, can_write: false, can_filter: true, allow_sensitive: false }], lookup_fields: [], ...over,
});
const role = (over: Partial<RoleView> = {}): RoleView => ({ id: 'r1', name: 'Buyer', is_visitor: false, user_count: 1, grants: [], ...over });
const ROLES = [{ id: 'r1', name: 'Buyer', is_visitor: false, user_count: 1 }, { id: 'r2', name: 'Chat', is_visitor: true, user_count: 0 }];
const POLICY: AccountPolicy = {
  signup_mode: 'invite_only', signup_domains: [], signup_role_ref: null, oidc_providers: [], terms_version: null, privacy_version: null, editable_profile_fields: [], page_size_cap: 100, allowed_cidrs: [],
  records_rpm: 6000, username_min_len: 3, username_max_len: 12, username_blocked_words: [], username_reserved: [], trusted_server_login: false, row_version: 7,
};

const field = (name: string, field_type: FieldSchema['field_type'] = 'text', target?: string, over: Partial<FieldSchema> = {}): FieldSchema =>
  ({ id: name, entity_id: 'e', name, display_name: name, field_type, options: target ? { target_entity_name: target } : null, sort_order: 0, is_required: false, ...over }) as FieldSchema;
const schema = (name: string, ...fields: FieldSchema[]): EntitySchema => ({ id: name, name, plural_name: name, fields, relationships: [], primary_name_attribute: 'number' });
const SCHEMAS: Record<string, EntitySchema> = {
  sales_order: schema('sales_order', field('number'), field('status'), field('phone'), field('scan', 'file'), field('iban', 'text', undefined, { is_sensitive: true }), field('account_ref', 'lookup', 'account'),
    field('buyer_ref', 'lookup', 'webportal_user'), field('owner_ref', 'lookup', 'user_account')),
  price: schema('price', field('number'), field('amount', 'currency')),
  webportal_user: schema('webportal_user', field('name'), field('phone'), field('account_ref', 'lookup', 'account'), field('owner_ref', 'lookup', 'user_account'), field('webportal_ref', 'lookup', 'webportal')),
};
const providers = [
  { provide: EntityService, useValue: { getSchema: (name: string) => of(SCHEMAS[name] ?? schema(name)) } },
  { provide: AdminService, useValue: { listEntities: () => of(['sales_order', 'price', 'account', 'user_account', 'audit_event', 'webportal_user'].map(name => ({ id: name, logicalname: name, name }))) } },
];
const stand = (answers: Record<string, unknown> = {}, options: AdminPageOptions = {}) => adminPage(`${ROOT}`, {
  '': [PORTAL], '/p1': PORTAL, '/p1/roles': { items: ROLES }, '/p1/roles/r1': role({ grants: [right()] }), '/p1/roles/r2': role({ id: 'r2', name: 'Chat', is_visitor: true }), '/p1/entities': { items: [] },
  '/p1/users': { items: [person()], total: 1 }, '/p1/auth-policy': POLICY, '/p1/erasure-requests': { items: [], total: 0 }, ...answers,
}, { ...options, providers });

describe('web portals', () => {
  it('are listed with their address and whether they are switched on', async () => {
    stand();
    const page = await openInTest(PortalsComponent);
    expect(page.rows('portals')[0]).toContain('Customers');
    expect(page.rows('portals')[0]).toContain('/p/customers');
    expect(page.rows('portals')[0]).toContain('portalAdmin.states.off');
  });

  it('get an address from their name, start switched off and open then', async () => {
    const { sent } = stand({ '': [], 'post ': { ...PORTAL, id: 'p9' } });
    const page = await openInTest(PortalsComponent);
    await page.press('[data-new]');
    await page.type('[data-name]', ' Partner Portal! ');
    await page.submit('#new-portal');
    expect(sent).toEqual([['post', '', { name: 'Partner Portal!', keyword: 'partner-portal', portal_type: 'authenticated', is_enabled: false, owning_team_ref: null }]]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'p9' } }));
  });

  it('say that an address is taken, in words', async () => {
    expect([addressFrom('  A & B  '), addressFrom('بوابة')]).toEqual(['a-b', '']);
    adminPage('/api/v1/admin/', {}, { refuse: 'webportals', providers });
    const page = await openInTest(NewPortalComponent);
    await page.type('[data-name]', 'Customers');
    await page.submit('form');
    expect(page.text('[data-failed]')).toContain('portalAdmin.addressTaken');
  });
});

describe('one web portal', () => {
  it('is switched on at once, and off only when asked for', async () => {
    const { all, confirm, sent } = stand();
    const page = await openInTest(PortalComponent, { id: 'p1' });
    all['/p1'] = { ...PORTAL, is_enabled: true, row_version: 4 };
    await page.press('[data-turn-on]');
    expect(page.find<HTMLAnchorElement>('[data-open]').getAttribute('href')).toBe('/p/customers');
    confirm.mockResolvedValueOnce(false);
    await page.press('base-page-header base-menu button');
    await page.press('[data-turn-off]');
    expect(sent).toEqual([['patch', '/p1/settings', { is_enabled: true, row_version: 3 }]]);
    await page.press('base-page-header base-menu button');
    await page.press('[data-turn-off]');
    expect(sent.at(-1)).toEqual(['patch', '/p1/settings', { is_enabled: false, row_version: 4 }]);
  });

  it('has neither people nor roles when nobody signs in to it', async () => {
    stand({ '/p1': { ...PORTAL, portal_type: 'anonymous' } });
    const page = await openInTest(PortalComponent, { id: 'p1', tab: 'roles' });
    expect(page.has('[role="tab"]')).toBe(false);
    expect(page.has('xrm-portal-settings')).toBe(true);
  });
});

describe('the people of a portal', () => {
  it('are added with their role and invited, one step after the other', async () => {
    const { sent } = stand({ '/p1/users': { items: [], total: 0 }, 'post /p1/users': person({ id: 'x2', name: 'Omar' }), 'post /p1/users/x2/invite': { expires_at: '2026-12-31T10:00:00Z' } });
    const page = await openInTest(PortalPeopleComponent, { portal: 'p1' });
    await page.press('[data-add-person]');
    await page.type('[data-name]', 'Omar');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-email]', 'omar@example.com');
    // The visitors' role is nobody's.
    expect(page.text('[data-role]')).not.toContain('Chat');
    await page.type('[data-role]', 'r1', 'change');
    await page.submit('#new-portal-person');
    expect(sent).toEqual([['post', '/p1/users', { name: 'Omar', email: 'omar@example.com' }], ['put', '/p1/users/x2/role', { role_id: 'r1' }], ['post', '/p1/users/x2/invite', {}]]);
    expect(page.text('[data-done]')).toContain('portalAdmin.people.addedInvited Omar 31 Dec 2026');
  });

  it('are shown with their role, and lose it again', async () => {
    const { sent } = stand();
    const page = await openInTest(PortalPeopleComponent, { portal: 'p1' });
    expect(page.rows('portal-people')[0]).toContain('Buyer');
    await page.press('base-data-table base-menu button');
    await page.press('[data-role="x1"]');
    await page.type('[data-role-choice]', '', 'change');
    await page.submit('#portal-role-of');
    expect(sent).toEqual([['delete', '/p1/users/x1/role']]);
  });

  it('are erased only when asked for, and their copy leads to the request it is', async () => {
    const { confirm, sent } = stand({ 'post /p1/users/x1/export': { id: 'd1', scopes: [{ exported_rows: 2 }, { exported_rows: 3 }] } });
    const page = await openInTest(PortalPeopleComponent, { portal: 'p1' });
    await page.press('base-data-table base-menu button');
    await page.press('[data-copy-of]');
    expect(page.text('[data-copy]')).toContain('portalAdmin.people.copied 5 5');
    expect(page.find<HTMLAnchorElement>('[data-copy] a').getAttribute('href')).toBe('/xrm/admin/data-protection/dsr?id=d1');
    confirm.mockResolvedValueOnce(false);
    await page.press('base-data-table base-menu button');
    await page.press('[data-erase]');
    expect(sent).toHaveLength(1);
  });
});

describe('the roles of a portal', () => {
  it('say in words whose records they open', async () => {
    stand({ '/p1/roles/r1': role({ grants: [
      right({ conditions: [{ field: 'account_ref', operator: 'eq', value_ref: '@portal_user.account_ref' }, { field: 'status', operator: 'ne', value: 'draft' }], lookup_fields: ['number', 'phone'] }),
      right({ entity: 'price', conditions: [{ field: 'number', operator: 'eq', value: 'A1' }] }),
    ] }) });
    const page = await openInTest(PortalRolesComponent, { portal: PORTAL });
    const [price, order] = page.rows('portal-rights');
    expect(order).toContain('portalAdmin.right.theirs account_ref account_ref and status rights.compare.isNot draft');
    expect(order).toContain('portalAdmin.right.foundBy number and phone');
    expect(price).toContain('number rights.compare.is A1');
  });

  it('are made, renamed and deleted, with a reason when that is refused', async () => {
    const { all, sent } = stand({ 'post /p1/roles': { id: 'r7' } }, { refuse: '/p1/roles/r1' });
    const page = await openInTest(PortalRolesComponent, { portal: PORTAL });
    await page.press('[data-new-role]');
    // There is a role for visitors already.
    expect(page.has('[data-visitors]')).toBe(false);
    await page.type('[data-role-name]', 'Finance');
    await page.submit('#portal-role');
    expect(sent).toEqual([['post', '/p1/roles', { name: 'Finance', is_visitor: false }]]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { role: 'r7' } }));
    all['/p1/roles'] = { items: ROLES };
    await page.press('.with-list base-menu button');
    await page.press('[data-delete-role]');
    expect(page.text('[data-failed]')).toContain('portalAdmin.roles.inUse');
  });

  it('warn when what people add would belong to nobody', async () => {
    stand({ '/p1/roles/r1': role({ grants: [right({ can_create: true })] }) });
    const page = await openInTest(PortalRolesComponent, { portal: { ...PORTAL, owning_team_ref: null } });
    expect(page.has('[data-teamless]')).toBe(true);
    await page.give({ portal: PORTAL });
    expect(page.has('[data-teamless]')).toBe(false);
  });
});

describe('what a role opens', () => {
  const open = (inputs: Record<string, unknown> = {}) => openInTest(PortalRightComponent, { portal: 'p1', role: role(), ...inputs });

  it('offers only record types a portal may show, and each only once', async () => {
    stand();
    const page = await open({ role: role({ grants: [right()] }) });
    expect(page.part(TypePickerComponent).options().map(one => one.value)).toEqual(['account', 'price']);
  });

  it('starts with the records of the person who is signed in', async () => {
    const { sent } = stand();
    const page = await open();
    const saved = vi.fn();
    page.fixture.componentInstance.saved.subscribe(saved);
    page.part(TypePickerComponent).value.set('sales_order');
    await page.settle();
    // By the field that holds the person, or by the company both name; never by who owns it among the staff.
    expect([...page.page.querySelectorAll<HTMLInputElement>('[data-link]')].map(box => [box.dataset['link'], box.checked])).toEqual([['buyer_ref', true], ['account_ref', false]]);
    await page.press('[data-can="add"]');
    expect(page.find<HTMLSelectElement>('[data-keeper]').value).toBe('buyer_ref');
    await page.submit('#portal-right');
    expect(sent).toEqual([
      ['put', '/p1/entities/sales_order', { portal_user_field: 'buyer_ref' }],
      ['put', '/p1/roles/r1/grants/sales_order', {
        can_read: true, can_create: true, can_update: false, can_delete: false, conditions: [{ field: 'buyer_ref', operator: 'eq', value_ref: '@portal_user.id' }],
        fields: [{ field: 'number', can_read: true, can_write: false, can_filter: false, allow_sensitive: false }], lookup_fields: [],
      }],
    ]);
    expect(saved).toHaveBeenCalledWith('sales_order');
  });

  it('lets everybody only look, and never without a condition', async () => {
    const { sent } = stand();
    const page = await open();
    page.part(TypePickerComponent).value.set('price');
    await page.settle();
    expect(page.find<HTMLInputElement>('[value="theirs"]').disabled).toBe(true);
    expect(page.find<HTMLInputElement>('[data-can="add"]').disabled).toBe(true);
    expect(page.has('[data-needed]')).toBe(true);
    expect(page.find<HTMLButtonElement>('[data-save-right]').disabled).toBe(true);
    page.part(RightConditionsComponent).added.emit({ field: 'number', compare: 'isNot', value: 'X' });
    await page.settle();
    await page.submit('#portal-right');
    expect(sent.at(-1)?.[2]).toMatchObject({ can_read: true, can_create: false, conditions: [{ field: 'number', operator: 'ne', value: 'X' }] });
  });

  it('keeps fields closed that lead to closed records, and sensitive ones until they are allowed', async () => {
    const { sent } = stand();
    const page = await open({ role: role({ grants: [right()] }), type: 'sales_order' });
    const add = async (name: string) => { page.part(FieldPickerComponent, 'xrm-portal-right-fields').chosen.emit({ value: name, label: name }); await page.settle(); };
    // Never offered: a field that names somebody of the staff.
    expect(page.part(FieldPickerComponent, 'xrm-portal-right-fields').options().map(one => one.value)).not.toContain('owner_ref');
    await add('account_ref');
    expect(page.text('[data-closed]')).toContain('portalAdmin.right.closed account_ref account');
    expect(page.find<HTMLButtonElement>('[data-save-right]').disabled).toBe(true);
    await page.press('[data-field="account_ref"] [data-drop-field]');
    await add('iban');
    expect(page.find<HTMLButtonElement>('[data-save-right]').disabled).toBe(true);
    await page.press('[data-field="iban"] [data-secret]');
    await add('scan');
    expect(page.has('[data-field="scan"] [data-searched]')).toBe(false);
    await page.submit('#portal-right');
    expect(sent.at(-1)?.[2]).toMatchObject({ fields: [{ field: 'number', can_filter: true }, { field: 'iban', allow_sensitive: true }, { field: 'scan', can_read: true }] });
  });

  it('says what people have to fill in for a record to be theirs', async () => {
    stand();
    const page = await open({ role: role({ grants: [right(), right({ entity: 'account' })] }), type: 'sales_order' });
    await page.press('[data-can="add"]');
    expect(page.text('[data-unfilled]')).toContain('portalAdmin.right.unfilled account_ref');
    page.part(FieldPickerComponent, 'xrm-portal-right-fields').chosen.emit({ value: 'account_ref', label: 'account_ref' });
    await page.settle();
    await page.press('[data-field="account_ref"] [data-filled]');
    expect(page.has('[data-unfilled]')).toBe(false);
  });

  it('shows visitors nothing before somebody has understood that everybody can see it', async () => {
    const { sent } = stand();
    const page = await open({ role: role({ id: 'r2', is_visitor: true }) });
    page.part(TypePickerComponent).value.set('sales_order');
    await page.settle();
    expect(page.has('[value="theirs"]')).toBe(false);
    expect(page.find<HTMLInputElement>('[data-can="remove"]').disabled).toBe(true);
    page.part(RightConditionsComponent).added.emit({ field: 'status', compare: 'is', value: 'sent' });
    await page.settle();
    await page.press('[data-can="see"]');
    page.part(FieldsPickerComponent).names.set(['number']);
    await page.settle();
    expect(page.has('[data-find-count]')).toBe(true);
    page.part(FieldsPickerComponent).names.set(['number', 'phone']);
    await page.settle();
    expect(page.text('[data-exposure]')).toContain('portalAdmin.right.exposedOne status rights.compare.is sent number');
    expect(page.find<HTMLButtonElement>('[data-save-right]').disabled).toBe(true);
    await page.press('[data-understood]');
    await page.submit('#portal-right');
    expect(sent).toEqual([['put', '/p1/roles/r2/grants/sales_order', expect.objectContaining({ can_read: false, conditions: [{ field: 'status', operator: 'eq', value: 'sent' }], lookup_fields: ['number', 'phone'] })]]);
  });
});

describe('how a portal is set up', () => {
  it('stores the account rules as a whole, the lists as lists', async () => {
    const { sent } = stand({ 'put /p1/auth-policy': { ...POLICY, signup_mode: 'domain_allowlist', signup_domains: ['example.com'], row_version: 8 } });
    const page = await openInTest(PortalAccountsComponent, { portal: 'p1' });
    await page.press('[value="domain_allowlist"]');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-list="signup_domains"]', ' Example.com \n\n');
    await page.type('[data-count="records_rpm"]', '10');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-count="records_rpm"]', '600');
    await page.submit('form');
    expect(sent).toEqual([['put', '/p1/auth-policy', { ...POLICY, signup_mode: 'domain_allowlist', signup_domains: ['example.com'], records_rpm: 600 }]]);
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
  });

  it('sends only what was changed, and asks before everybody is signed out', async () => {
    const { confirm, sent } = stand({}, { refuse: '/p1/settings' });
    const page = await openInTest(PortalSettingsComponent, { portal: PORTAL });
    confirm.mockResolvedValueOnce(false);
    await page.press('[value="anonymous"]');
    await page.submit('form');
    expect(sent).toEqual([]);
    await page.press('[value="authenticated"]');
    await page.type('[data-address]', 'clients');
    await page.press('[data-second]');
    await page.submit('form');
    expect(sent).toEqual([['patch', '/p1/settings', { keyword: 'clients', mfa_policy: 'required', row_version: 3 }]]);
    expect(page.text('[data-failed]')).toContain('portalAdmin.addressTaken');
  });

  it('answers requests to be erased', async () => {
    const request = (id: string, status: string) => ({ id, webportal_user_id: 'x1', status, requested_at: '2026-12-01T08:00:00Z', handled_by: null, handled_at: null });
    const { sent } = stand({ '/p1/erasure-requests': { items: [request('q1', 'open'), request('q2', 'rejected')], total: 2 } });
    const page = await openInTest(PortalErasureComponent, { portal: 'p1' });
    expect(page.rows('portal-erasure')[0]).toContain('name of x1');
    expect(page.has('[data-erase="q2"]')).toBe(false);
    await page.press('[data-turn-down="q1"]');
    await page.press('[data-erase="q1"]');
    expect(sent).toEqual([['post', '/p1/erasure-requests/q1/reject', {}], ['post', '/p1/users/x1/erase', {}]]);
  });
});
