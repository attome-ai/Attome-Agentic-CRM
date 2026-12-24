import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testColumn } from '../../../../testing/list';
import { pageProviders } from '../../../../testing/page-providers';
import { QueryEditorComponent } from './query-editor.component';

const QUERY = { id: 'q1', name: 'Open deals', sql_query: 'SELECT id FROM deal', required_privilege: 'deal.read', is_report: false, owner_layer: 'project', entity_logical_name: null };

describe('QueryEditorComponent', () => {
  let query: Record<string, unknown>;
  const get = vi.fn((path: string) => of(path.startsWith('/api/v1/admin/queries/') ? query : []));
  const post = vi.fn((path: string, _body: unknown) => of(path === '/api/v1/query/execute'
    ? { metadata: {}, data: { records: [{ amount: 1200 }], columns: [testColumn('amount', 'number', { display_name: 'Amount' })], total: 1 } }
    : { ...QUERY, id: 'q2' }));
  const patch = vi.fn((_path: string, body: object) => of({ ...QUERY, ...body }));

  beforeEach(() => {
    query = QUERY;
    [get, post, patch].forEach(mock => mock.mockClear());
    TestBed.configureTestingModule({ imports: [QueryEditorComponent], providers: pageProviders({ get, getAllPages: get, post, patch }) });
  });

  async function open(id: string, copy?: string) {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(QueryEditorComponent);
    fixture.componentRef.setInput('id', id);
    if (copy) fixture.componentRef.setInput('copy', copy);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    const mark = <T extends HTMLElement>(name: string) => el.querySelector<T>(`[data-testid="${name}"]`);
    return { fixture, editor: fixture.componentInstance, el, mark, navigate };
  }

  it('opens a query, saves the change and shows its first rows', async () => {
    const { fixture, mark, el } = await open('q1');
    const sql = mark<HTMLTextAreaElement>('query-sql')!;
    expect(sql.value).toBe('SELECT id FROM deal');
    sql.value = 'SELECT id, amount FROM deal';
    sql.dispatchEvent(new Event('input', { bubbles: true }));
    mark('query-save')!.click();
    await fixture.whenStable();
    expect(patch).toHaveBeenCalledWith('/api/v1/admin/queries/q1', expect.objectContaining({ sql_query: 'SELECT id, amount FROM deal', required_privilege: 'deal.read' }));
    expect(el.textContent).toContain('queryPages.saved');

    mark('query-try')!.click();
    await fixture.whenStable();
    expect(mark('query-rows')!.textContent).toContain('1,200');
  });

  it('only shows one that came with an app; a copy of it is a new query', async () => {
    query = { ...QUERY, owner_layer: 'product' };
    const { mark, el } = await open('q1');
    expect(mark('query-save')).toBeNull();
    expect(mark<HTMLTextAreaElement>('query-sql')!.matches(':disabled')).toBe(true);
    expect(el.querySelector('a[href*="copy=q1"]')).not.toBeNull();
  });

  it('starts a copy with the SQL of the other', async () => {
    query = { ...QUERY, owner_layer: 'product' };
    const { fixture, mark, navigate } = await open('new', 'q1');
    expect(mark<HTMLInputElement>('query-name')!.value).toBe('queryPages.copyOf Open deals');
    mark('query-save')!.click();
    await fixture.whenStable();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/queries', expect.objectContaining({ sql_query: 'SELECT id FROM deal' }));
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/queries', 'q2'], { replaceUrl: true });
  });

  // regression: a query that was made by choosing opened here with an empty box.
  it('opens a query without SQL where it was made', async () => {
    query = { ...QUERY, sql_query: '', query_spec: { entity: 'deal' } };
    const { navigate } = await open('q1');
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/queries/builder'], { queryParams: { id: 'q1' }, replaceUrl: true });
  });

  it('asks for the SQL before it saves', async () => {
    const { editor } = await open('new');
    editor.save();
    expect(editor.problem()).toBe('queryPages.needSql');
    expect(post).not.toHaveBeenCalled();
  });
});
