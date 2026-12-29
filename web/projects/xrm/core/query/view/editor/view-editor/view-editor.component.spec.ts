import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testChoice, testColumn, testField, testLink } from '../../../../../testing/list';
import { pageProviders } from '../../../../../testing/page-providers';
import { AddColumnComponent } from '@attome/xrm/core/query/parts';
import { ViewEditorComponent } from './view-editor.component';

const SQL = 'SELECT id, created_at, name, stage FROM deal WHERE is_active IS NOT FALSE';
const VIEW = {
  id: 'v1', name: 'Open deals', icon: 'las la-star', entity_logical_name: 'e-deal', entity_name: 'deal', sql_query_ref: 'q1', query_name: 'Open deals',
  table_definition: [testColumn('name', 'text', { display_name: 'Deal' }), testColumn('stage', 'choice', { display_name: 'stage' })],
  is_default: false, is_active: true, kind: 'list', view_metadata: { filters: [{ field: 'stage', op: 'neq', value: 'lost' }], sort: '-name', mobile: { swipe: 'x' } },
  scope: 'system', owner_ref: null, owner_layer: 'project',
};
const QUERY = { id: 'q1', name: 'Open deals', sql_query: SQL, required_privilege: 'deal.read', is_report: false, owner_layer: 'project' };
const FIELDS = [
  testField('name'), testChoice('stage', ['new', 'won', 'lost']), testField('closes_on', 'date'), testField('amount', 'currency'), testLink('account_ref', 'account'),
];

describe('ViewEditorComponent', () => {
  let view: Record<string, unknown>;
  const get = vi.fn((path: string) => {
    if (path === '/api/v1/admin/views/v1') return of(view);
    if (path === '/api/v1/admin/queries/q1') return of(QUERY);
    if (path === '/api/v1/schema/deal') return of({ id: 'e-deal', name: 'Deal', plural_name: 'Deals', fields: FIELDS, relationships: [], primary_name_attribute: 'name' });
    if (path === '/api/v1/admin/entities') return of([{ id: 'e-deal', logicalname: 'deal', name: 'Deal' }]);
    return of([]);
  });
  const post = vi.fn((path: string, body: Record<string, unknown>) => {
    if (path === '/api/v1/admin/queries/describe') {
      const names = String(body['sql_query']).split('FROM')[0].match(/[a-z_]+/g) ?? [];
      return of(names.map(name => ({ name, data_type: 'string' })));
    }
    if (path === '/api/v1/query/execute') return of({ metadata: {}, data: { records: [], columns: [testColumn('name'), testColumn('stage')], total: 0 } });
    if (path === '/api/v1/admin/queries') return of({ ...QUERY, id: 'q2', ...body });
    return of({ ...VIEW, id: 'v2', ...body });
  });
  const patch = vi.fn((path: string, body: object) => of(path.includes('/queries/') ? { ...QUERY, ...body } : { ...VIEW, ...body }));

  beforeEach(() => {
    view = VIEW;
    [get, post, patch].forEach(mock => mock.mockClear());
    TestBed.configureTestingModule({ imports: [ViewEditorComponent], providers: pageProviders({ get, getAllPages: get, post, patch }) });
  });

  async function open(id: string, copy?: string) {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(ViewEditorComponent);
    fixture.componentRef.setInput('id', id);
    if (copy) fixture.componentRef.setInput('copy', copy);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const el: HTMLElement = fixture.nativeElement;
    const mark = <T extends HTMLElement>(name: string) => el.querySelector<T>(`[data-testid="${name}"]`);
    const columns = () => [...el.querySelectorAll('[data-testid="view-columns"] [data-column]')].map(row => row.getAttribute('data-column'));
    const add = async (name: string) => {
      const picker = fixture.debugElement.query(By.directive(AddColumnComponent)).componentInstance as AddColumnComponent;
      picker.take({ value: name, label: name });
      await settle();
    };
    const saved = () => patch.mock.calls.filter(([path]) => path === '/api/v1/admin/views/v1').at(-1)?.[1] as Record<string, unknown> | undefined;
    return { fixture, editor: fixture.componentInstance, el, mark, columns, add, saved, settle, navigate };
  }

  // regression: saving a view here dropped its conditions, its order and what a swipe does.
  it('keeps what a view had when its name is changed, and leaves its query alone', async () => {
    const { editor, mark, saved } = await open('v1');
    editor.name.set('Deals in progress');
    await editor.save();
    expect(saved()).toMatchObject({
      name: 'Deals in progress', kind: 'list', icon: 'las la-star', sql_query_ref: 'q1',
      view_metadata: { filters: [{ field: 'stage', op: 'neq', value: 'lost' }], sort: '-name', mobile: { swipe: 'x' } },
    });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(mark<HTMLSelectElement>('view-sort')!.value).toBe('name');
  });

  it('adds a field by its name and has the query return it', async () => {
    const { editor, add, columns, saved } = await open('v1');
    await add('amount');
    expect(columns()).toEqual(['name', 'stage', 'amount']);
    // The server lets a list read a sensitive field of the record type it is for.
    expect(post).toHaveBeenCalledWith('/api/v1/admin/queries/describe', { sql_query: expect.stringContaining('amount'), entity_logical_name: 'e-deal' });
    await editor.save();
    expect(patch).toHaveBeenCalledWith('/api/v1/admin/queries/q1', { sql_query: expect.stringContaining('amount') });
    expect((saved()!['table_definition'] as { name: string }[]).map(column => column.name)).toEqual(['name', 'stage', 'amount']);
    expect(saved()!['table_definition']).not.toContainEqual(expect.objectContaining({ key: expect.anything() }));
  });

  it('adds a field of a linked record without a change to the query', async () => {
    const { fixture, editor, columns, saved, settle } = await open('v1');
    const picker = fixture.debugElement.query(By.directive(AddColumnComponent)).componentInstance as AddColumnComponent;
    picker.added.emit({ name: 'account_ref.city', label: 'Account \u203a City', shape: { name: 'city', type: 'text' } });
    await settle();
    expect(columns()).toEqual(['name', 'stage', 'account_ref.city']);
    await editor.save();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(saved()!['table_definition']).toContainEqual(expect.objectContaining({ name: 'account_ref.city', display_name: 'Account \u203a City', is_sortable: false }));
  });

  it('says so when the SQL is too clever to add a field to', async () => {
    const { el, add, columns, mark } = await open('v1');
    post.mockImplementationOnce(() => of([{ name: 'name', data_type: 'string' }])).mockImplementationOnce(() => of([]));
    await add('amount');
    expect(columns()).toEqual(['name', 'stage']);
    expect(el.textContent).toContain('viewPages.notAdded');
    expect(mark('view-sql')).not.toBeNull();
  });

  it('moves a column, names it and takes it out', async () => {
    const { el, editor, columns, settle, saved } = await open('v1');
    el.querySelector<HTMLButtonElement>('[data-column="stage"] [data-up]')!.click();
    await settle();
    expect(columns()).toEqual(['stage', 'name']);
    const heading = el.querySelector<HTMLInputElement>('[data-column="stage"] [data-heading]')!;
    // A heading that only repeats the field's name counts as none.
    expect(heading.value).toBe('');
    heading.value = 'Step';
    heading.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-column="name"] [data-take-out]')!.click();
    await settle();
    expect(columns()).toEqual(['stage']);
    await editor.save();
    expect(saved()!['table_definition']).toMatchObject([{ name: 'stage', display_name: 'Step', is_visible: true }, { name: 'name', is_visible: false }]);
  });

  it('makes a board of it, with the most cards for a column', async () => {
    const { el, editor, settle, saved } = await open('v1');
    el.querySelector<HTMLButtonElement>('[data-kind="kanban"]')!.click();
    await settle();
    await editor.save();
    expect(editor.problem()).toBe('queryAdmin.viewKind.stateFieldRequired');
    const field = el.querySelector<HTMLSelectElement>('[data-setting="stateField"]')!;
    field.value = 'stage';
    field.dispatchEvent(new Event('change'));
    await settle();
    const most = el.querySelector<HTMLInputElement>('[data-limit="new"]')!;
    most.value = '5';
    most.dispatchEvent(new Event('input'));
    await editor.save();
    expect(saved()).toMatchObject({ kind: 'kanban', icon: 'las la-columns', view_metadata: { state_field: 'stage', wip_limits: { new: 5 } } });
  });

  it('shows the usual columns of a view that names none, and leaves it so', async () => {
    view = { ...VIEW, table_definition: null };
    const { editor, columns, saved } = await open('v1');
    expect(columns()).toEqual(['name', 'stage']);
    await editor.save();
    expect(saved()!['table_definition']).toBeNull();
  });

  it('only shows one that came with an app, and copies it into a view with a query of its own', async () => {
    view = { ...VIEW, owner_layer: 'product' };
    const shown = await open('v1');
    expect(shown.mark('view-save')).toBeNull();
    expect(shown.mark<HTMLInputElement>('view-name')!.matches(':disabled')).toBe(true);
    expect(shown.mark<HTMLAnchorElement>('view-copy')!.getAttribute('href')).toContain('copy=v1');

    const { editor, add, navigate } = await open('new', 'v1');
    expect(editor.name()).toBe('queryPages.copyOf Open deals');
    await add('amount');
    await editor.save();
    expect(patch).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/queries', expect.objectContaining({ required_privilege: 'deal.read', sql_query: expect.stringContaining('amount') }));
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/views', expect.objectContaining({ sql_query_ref: 'q2', entity_logical_name: 'e-deal' }));
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/views', 'v2'], { replaceUrl: true });
  });

  it('starts a view of a record type without a list by its name', async () => {
    const { editor, columns, settle } = await open('new');
    await editor.pickType('deal');
    await settle();
    expect(editor.sql()).toContain('FROM "deal"');
    expect(columns()).toEqual(['created_at', 'name']);
    await editor.save();
    expect(editor.problem()).toBe('viewPages.needs');
  });
});
