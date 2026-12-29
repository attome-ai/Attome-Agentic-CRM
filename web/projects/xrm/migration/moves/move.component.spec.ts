import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { PickListComponent } from '@attome/base/ui';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { type Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import type { FieldMapping, TypeMapping } from './model-mapping';
import { MoveComponent } from './move.component';
import type { MoveLoad } from './moves.service';

const MOVE = '/api/v1/admin/migration-projects/m-1';
const field = (source: string, more: Partial<FieldMapping> = {}): FieldMapping => ({
  source, source_label: source, source_type: 'string', action: 'map', target: source.toLowerCase(), field_type: 'text', type_mismatch: false, lookup_target: null, choices: [], ...more,
});
const ACCOUNT: TypeMapping = { source: 'Account', source_label: 'Companies', action: 'map', target: 'account', attributes: [
  field('Name'), field('Phone'), field('Mobile', { target: 'phone' }), field('Tier__c', { source_label: 'Tier', action: 'create', target: 'tier', field_type: 'choice', choices: [{ source: 'Gold', target: null }] }),
  field('Industry', { field_type: 'choice', choices: [{ source: 'Food', target: 'food' }, { source: 'Steel', target: null }] }), field('Fax', { action: 'skip' }),
] };
const TRUCK: TypeMapping = { source: 'Truck__c', source_label: 'Truck', action: 'create', target: 'truck', attributes: [field('Plate', { action: 'create' })] };
const LOG: TypeMapping = { source: 'Log', source_label: 'Log', action: 'skip', target: 'log', attributes: [] };
const there = (type: TypeMapping) => ({ name: type.source, label: type.source_label, fields: type.attributes.map(one => ({ name: one.source, label: one.source_label, attome_type: one.source === 'Fax' ? 'date' : one.field_type, lookup_target: null, choices: one.choices.map(choice => choice.source) })) });
const doc = (more: object = {}) => ({
  project_id: 'm-1', row_version: 4, source_model: { entities: [ACCOUNT, TRUCK, LOG].map(there) }, problems: [],
  mapping: { entities: [ACCOUNT, TRUCK, LOG], users: [{ source: 'p1', name: 'Sara There', email: 'sara@there.example', target: null }], roles: [] }, ...more,
});
const HERE: Record<string, object[]> = {
  account: [{ name: 'name', display_name: 'Name', field_type: 'text' }, { name: 'phone', display_name: 'Phone', field_type: 'text' }, { name: 'industry', display_name: 'Industry', field_type: 'choice', options: { choices: ['food', 'metal'], option_labels: { food: 'Food', metal: 'Metal' } } }],
  lead: [{ name: 'name', display_name: 'Name', field_type: 'text' }, { name: 'fax', display_name: 'Fax', field_type: 'number' }],
};
const load = (id: string, more: Partial<MoveLoad> = {}): MoveLoad => ({ id, kind: 'full', status: 'loaded', counts: { entities: 2, rows: 1500 }, unfinished: 0, error: null, created_by: 'u-1', created_at: '2026-12-24T08:00:00Z', started_at: null, ...more });
const notFound = () => throwError(() => ({ kind: 'not_found', status: 404, message: '' }));

describe('MoveComponent (A24-T3)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(inputs: Record<string, string> = {}, { mapping = doc() as object | null, loads = [] as MoveLoad[], compare = [] as object[], yes = true } = {}) {
    const server = { mapping, loads };
    const api = {
      get: vi.fn((path: string): Observable<unknown> => {
        if (path === MOVE) return of({ id: 'm-1', name: 'Old CRM', source_ref: 'Our Salesforce', created_by: 'u-1', created_at: '2026-12-01T08:00:00Z', load_status: null, loaded_at: null });
        if (path === `${MOVE}/model-mapping`) return server.mapping ? of(server.mapping) : notFound();
        if (path === `${MOVE}/waves`) return of({ items: server.loads });
        if (path.endsWith('/compare')) return of({ entities: compare });
        if (path === '/api/v1/admin/migration-sources') return of({ items: [{ system: 'Our Salesforce', kind: 'salesforce' }] });
        const type = /^\/api\/v1\/schema\/(\w+)$/.exec(path)?.[1];
        return of(type ? { name: type, plural_name: `${type}s`, fields: HERE[type] ?? [] } : path.startsWith(MOVE.slice(0, -3)) ? null : { items: [], fields: [], attributes: [] });
      }),
      getAllPages: vi.fn(() => of([])),
      post: vi.fn((_path: string, _body?: unknown): Observable<unknown> => of({})),
      put: vi.fn((_path: string, body: { mapping: object }): Observable<unknown> => of(doc({ mapping: body.mapping, row_version: 5 }))),
      delete: vi.fn((_path: string): Observable<unknown> => of(undefined)),
    };
    const confirm = vi.fn(async (_: object) => yes);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
    return { ...await openInTest(MoveComponent, { id: 'm-1', ...inputs }), api, confirm, server };
  }
  const saved = (api: { put: { mock: { calls: unknown[][] } } }) => (api.put.mock.calls.at(-1)![1] as { mapping: { entities: TypeMapping[] }; row_version: number });

  it('reads the other system first, and shows what it proposes', async () => {
    const { api, text, press, has } = await open({}, { mapping: null });
    expect(text('base-page-header')).toContain('Old CRM');
    expect(text('base-page-header')).toContain('Our Salesforce Salesforce');
    api.post.mockImplementation(path => of(path.endsWith('/draft') ? doc() : { source_model: { entities: [] } }));
    await press('[data-read]');
    expect(api.post.mock.calls).toEqual([[`${MOVE}/source-model`, {}], [`${MOVE}/model-mapping/draft`, { source_model: { entities: [] } }]]);
    expect(has('[data-testid="move-type"]')).toBe(true);
  });

  it('says so when the other system cannot be read, with its answer for whoever looks after it', async () => {
    const { api, text, press, has } = await open({}, { mapping: null });
    api.post.mockReturnValue(throwError(() => ({ kind: 'validation', status: 422, message: 'INVALID_SESSION_ID' })));
    await press('[data-read]');
    expect(text('[data-refused]')).toContain('moves.readFailed');
    expect(text('[data-refused] details')).toContain('INVALID_SESSION_ID');
    expect(has('[data-read]')).toBe(true);
  });

  it('lists the record types there with where each goes, and the fields of the open one', async () => {
    const { page, rows } = await open();
    expect([...page.querySelectorAll('[data-object]')].map(one => one.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['Companiesmoves.goesInto account', 'Truckmoves.asNewType Truck', 'Logmoves.leftOut']);
    const [, phone, mobile, tier, industry, fax] = rows('move-fields');
    // Two of its fields go into one here.
    expect(phone).toContain('moves.together Mobile');
    expect(mobile).toContain('moves.together Phone');
    expect(tier).toContain('moves.asNewField Tier fieldTypes.choice');
    expect(industry).toContain('moves.choicesAdded 1 1');
    expect(fax).not.toContain('moves.');
  });

  it('sends a field somewhere else, warns when its values may not fit, and saves everything at once', async () => {
    const { api, choose, rows, find, press, has, text } = await open();
    expect(has('[data-save]')).toBe(false);
    await choose('here-Fax', '+');
    expect(rows('move-fields')[5]).toContain('moves.asNewField Fax fieldTypes.date');
    await choose('here-Fax', 'industry');
    expect(rows('move-fields')[5]).toContain('moves.mismatch fieldTypes.date fieldTypes.choice');
    await choose('here-Fax', 'phone');
    expect(rows('move-fields')[5]).toContain('moves.together Phone and Mobile');
    await press('[data-save]');
    expect(saved(api).row_version).toBe(4);
    expect(saved(api).mapping.entities[0].attributes[5]).toEqual(expect.objectContaining({ action: 'map', target: 'phone', type_mismatch: false }));
    expect(text('[role="status"]')).toBe('moves.saved');
    expect(has('[data-save]')).toBe(false);
    expect(find('[data-tab="types"]').getAttribute('aria-selected')).toBe('true');
  });

  it('sends the records to another type here, and matches the fields anew', async () => {
    const { api, part, settle, press, rows } = await open();
    part(TypePickerComponent, 'xrm-move-type').value.set('lead');
    await settle();
    await press('[data-save]');
    expect(saved(api).mapping.entities[0].target).toBe('lead');
    expect(saved(api).mapping.entities[0].attributes.map(one => `${one.source}:${one.action}:${one.target}`)).toEqual([
      'Name:map:name', 'Phone:create:phone', 'Mobile:create:mobile', 'Tier__c:create:tier', 'Industry:create:industry', 'Fax:skip:fax',
    ]);
    expect(rows('move-fields')[1]).toContain('moves.asNewField Phone');
  });

  it('never shows the fields of the type before while those of the next are on their way', async () => {
    const { part, api, give, has } = await open();
    expect(has('[data-testid="here-Name"]')).toBe(true);
    const items = part(PickListComponent).items();
    expect(items.map(one => one.id)).toEqual(['Account', 'Truck__c', 'Log']);
    await give({ type: 'Truck__c' });
    expect(has('[data-testid="here-Plate"]')).toBe(false);
    expect(has('[data-bring="Plate"]')).toBe(true);
    expect(api.get).not.toHaveBeenCalledWith('/api/v1/schema/truck', expect.anything());
  });

  it('makes a new record type: every field comes along unless it is left out, under a name programs can use', async () => {
    const { api, press, type, text, find } = await open();
    await press('[data-action="create"]');
    expect(find<HTMLInputElement>('[data-type-name]').value).toBe('account');
    await type('[data-type-name]', 'Old Company', 'change');
    expect(text('[data-testid="move-type"] .field-error')).toBe('moves.nameRule');
    await type('[data-type-name]', 'old_company', 'change');
    await press('[data-bring="Phone"]');
    await press('[data-save]');
    const [type0] = saved(api).mapping.entities;
    expect([type0.action, type0.target]).toEqual(['create', 'old_company']);
    expect(type0.attributes.map(one => one.action)).toEqual(['create', 'skip', 'create', 'create', 'create', 'skip']);
  });

  it('changes what a new field is, and which choice a value becomes', async () => {
    const { api, press, type, submit } = await open();
    await press('[data-details="Tier__c"]');
    await type('[data-kind]', 'text', 'change');
    await type('[data-name]', 'customer_tier');
    await submit('#move-field-form');
    await press('[data-details="Industry"]');
    await type('[data-value="Steel"]', 'metal', 'change');
    await submit('#move-field-form');
    await press('[data-save]');
    const { attributes } = saved(api).mapping.entities[0];
    expect(attributes[3]).toEqual(expect.objectContaining({ action: 'create', field_type: 'text', target: 'customer_tier' }));
    expect(attributes[4].choices).toEqual([{ source: 'Food', target: 'food' }, { source: 'Steel', target: 'metal' }]);
  });

  it('marks what cannot work until it is changed', async () => {
    const problems = [{ source: 'Account', field: 'Name', fault: 'no_such_field', target: 'name' }, { source: 'Truck__c', field: null, fault: 'entity_exists', target: 'truck' }];
    const { text, rows, choose, give, has } = await open({}, { mapping: doc({ problems }) });
    expect(text('[data-problems]')).toBe('moves.toSolve 2 2');
    expect(rows('move-fields')[0]).toContain('moves.fault.no_such_field name');
    await choose('here-Name', 'phone');
    expect(text('[data-problems]')).toBe('moves.toSolve 1 1');
    await give({ type: 'Truck__c' });
    expect(text('[data-problem]')).toBe('moves.fault.entity_exists truck');
    await give({ tab: 'loads' });
    expect(text('[data-waits]')).toBe('moves.saveFirst');
    expect(has('[data-load]:disabled')).toBe(true);
  });

  it('says when somebody else saved in the meantime, and shows theirs on request', async () => {
    const { api, choose, press, text, server, has } = await open();
    await choose('here-Fax', '+');
    api.put.mockReturnValue(throwError(() => ({ kind: 'version_conflict', status: 409, message: '' })));
    await press('[data-save]');
    expect(text('[role="alert"]')).toBe('moves.changedMeanwhile');
    server.mapping = doc({ row_version: 9 });
    await press('[data-drop]');
    expect([has('[data-save]'), has('[role="alert"]')]).toEqual([false, false]);
  });

  it('says who the people there are here', async () => {
    const { rows, find } = await open({ tab: 'people' });
    expect(rows('move-people')).toHaveLength(1);
    expect(rows('move-people')[0]).toContain('sara@there.example');
    expect(find('[data-testid="person-p1"]').getAttribute('placeholder') ?? find('[data-testid="person-p1"]').innerHTML).toContain('moves.nobody');
  });

  it('loads everything the first time, then only what changed, and asks before the last load', async () => {
    const { api, press, text, server, settle, confirm, has } = await open({ tab: 'loads' });
    expect(text('[data-load]')).toBe('moves.loadAll');
    expect(has('[data-final]')).toBe(false);
    server.loads = [load('w-1', { status: 'running', counts: {} })];
    await press('[data-load]');
    expect(api.post).toHaveBeenLastCalledWith(`${MOVE}/waves`, { cut_over: false });
    expect([text('[role="status"]'), text('[data-waits]')]).toEqual(['moves.started', 'moves.runs']);
    server.loads = [load('w-1', { unfinished: 2 })];
    vi.advanceTimersByTime(3000);
    await settle();
    expect(text('[data-testid="move-loads"]')).toContain('moves.status.writing');
    server.loads = [load('w-1')];
    vi.advanceTimersByTime(3000);
    await settle();
    expect(text('[data-testid="move-loads"]')).toContain('moves.status.loaded');
    expect(text('[data-testid="move-loads"]')).toContain('1,500');
    expect(text('[data-load]')).toBe('moves.loadChanges');
    await press('[data-final]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'moves.finalAsk' }));
    expect(api.post).toHaveBeenLastCalledWith(`${MOVE}/waves`, { cut_over: true });
  });

  it('takes back only the newest load, and says when a part of it was still at work', async () => {
    const { api, page, press, text } = await open({ tab: 'loads' }, { loads: [load('w-3', { status: 'failed', error: 'timeout' }), load('w-2', { kind: 'catch_up' }), load('w-1')] });
    expect(text('[data-stopped]')).toContain('timeout');
    expect([...page.querySelectorAll('[data-take-back]')].map(one => one.getAttribute('data-take-back'))).toEqual(['w-2']);
    api.post.mockReturnValue(of({ busy: 1 }));
    await press('[data-take-back]');
    expect(api.post).toHaveBeenLastCalledWith(`${MOVE}/waves/w-2/rollback`);
    expect(text('[role="status"]')).toBe('moves.takenBackPartly');
  });

  it('compares a load with what was sent: refused rows lead to their reasons, differing records to themselves', async () => {
    const compare = [{ entity: 'account', unfinished: 0, sent: 100, invalid: 3, refused_in: [{ id: 'i-7', invalid: 3 }], created: 90, updated: 7, live: 89, samples: [{ record_id: 'a-1', mismatched: ['phone'] }, { record_id: 'a-2', mismatched: [] }] }];
    const { press, rows, find } = await open({ tab: 'loads' }, { loads: [load('w-1')], compare });
    await press('[data-compare="w-1"]');
    expect(rows('loaded-types')[0]).toContain('100');
    expect(find('[data-refused="i-7"]').getAttribute('href')).toBe('/xrm/admin/migration?type=account&id=i-7');
    expect(rows('differing')).toHaveLength(1);
    expect(rows('differing')[0]).toContain('name of a-1');
    expect(rows('differing')[0]).toContain('Phone');
  });

  it('deletes a move after asking; the records stay', async () => {
    const { api, press, confirm, goTo } = await open();
    await press('[data-testid="move-more"]');
    await press('[data-delete]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'moves.deleteAsk Old CRM', message: 'moves.deleteText', variant: 'danger' }));
    expect(api.delete).toHaveBeenCalledWith(MOVE);
    expect(goTo).toHaveBeenCalledWith('/xrm/admin/migration?tab=systems');
  });
});
