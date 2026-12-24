import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import { MetadataExplorerComponent } from './metadata-explorer.component';

const page = (items: object[], part: object = {}) => ({ items, total: items.length, page: 1, page_size: 50, ...part });
const MODEL = '/api/v1/admin/model';
const form = { id: 'o1', name: 'Contact form', app: 'customer', owner_layer: 'customer', version_no: 2, state: 'draft', published: true, content_hash: 'h2', entity: 'contact', changed_at: '2026-10-14T00:00:00Z' };
const version = (no: number) => ({
  id: 'o1', kind: 'form', name: 'Contact form', owner_layer: 'customer', version_no: no, kind_schema_version: 1, state: no === 3 ? 'draft' : 'published',
  doc: { name: `Name ${no}` }, content_hash: `h${no}`, created_at: '2026-10-14T00:00:00Z',
});

const IMPACT = {
  kind: 'form', id: 'o1', version_no: 3, has_draft: true, changes: [], fields: [], affected_entities: ['contact'], affected_flows: [], warnings: ['No Arabic name'], security_change: false,
  issues: [{ path: '/tabs/0', code: 'unknown_field', message: 'old is not a field' }], blocked: ['the eval suite has not passed'],
  dependents: [{ from_kind: 'page', from_ref: 'p1' }, { from_kind: 'page', from_ref: 'p1' }, { from_kind: 'navigation', from_ref: 'n1' }], dependents_total: 3,
};

function answers(over: Record<string, () => Observable<unknown>> = {}) {
  return vi.fn((path: string, _query?: Record<string, string>): Observable<unknown> => {
    if (over[path]) return over[path]();
    switch (path) {
      case `${MODEL}/kinds`: return of(page([{ name: 'agent', object_count: 0 }, { name: 'form', object_count: 1200 }, { name: 'entity', object_count: 3 }]));
      case `${MODEL}/form/o1`: return of(version(3));
      case `${MODEL}/form/o1/impact`: return of(IMPACT);
      case `${MODEL}/form/o1/history`: return of(page([3, 2, 1].map(no => ({ version_no: no, state: no === 3 ? 'draft' : 'published', content_hash: `h${no}`, created_by: no === 3 ? 'u1' : null, created_at: '2026-10-14T00:00:00Z' }))));
      case `${MODEL}/form/o1/diff`: return of(page([{ op: 'replace', path: '/name', value: 'Name 3' }, { op: 'remove', path: '/old' }]));
      case `${MODEL}/navigation/a1`: return of({ ...version(1), id: 'a1', kind: 'navigation', name: 'Sales' });
      case `${MODEL}/navigation/a1/history`: return of(page([{ version_no: 1, state: 'published', content_hash: 'h1', created_by: null, created_at: '2026-10-14T00:00:00Z' }]));
      case `${MODEL}/navigation/a1/usage`: return of(page([{ item: 'Sales/Deals', opens: 40, last_opened: '2026-10-14', unused: false }, { item: 'Sales/Old quotes', opens: 0, last_opened: null, unused: true }]));
      default: return path.includes('/versions/') ? of(version(+path.split('/').at(-1)!)) : of(page(path === `${MODEL}/form` ? [form] : []));
    }
  });
}

function open(inputs: { kind?: string; id?: string } = {}, get = answers(), post = vi.fn()) {
  TestBed.configureTestingModule({ imports: [MetadataExplorerComponent], providers: pageProviders({ get, post }) });
  const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(MetadataExplorerComponent);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { fixture, host, get, go, mark: (name: string) => host.querySelector<HTMLElement>(`[data-testid="${name}"]`) };
}

describe('MetadataExplorerComponent', () => {
  it('names the kinds in words with how many there are, the empty ones last', () => {
    const { host } = open();

    expect([...host.querySelectorAll('[data-object]')].map(one => one.textContent?.trim())).toEqual(['Entity 3', 'Form 1,200', 'Agent 0']);
  });

  it('lists the definitions of the kind in the address', () => {
    const { mark, get } = open({ kind: 'form' });

    expect(get).toHaveBeenCalledWith(`${MODEL}/form`, { page: '1' });
    const row = mark('definitions')!.querySelector('tbody tr')!;
    expect(row.querySelector('a')?.getAttribute('href')).toBe('/xrm/model/explorer?kind=form&id=o1');
    // A draft over a version that is in use: both are said.
    expect(row.textContent).toContain('metadataExplorer.waiting');
    expect(row.textContent).toContain('contact');
  });

  it('puts the kind that is picked in the address', () => {
    const { host, go } = open();
    host.querySelector<HTMLElement>('[data-object="form"]')!.click();

    expect(go).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { kind: 'form' } }));
  });

  it('says so when the kinds do not come', () => {
    const { host } = open({}, answers({ [`${MODEL}/kinds`]: () => throwError(() => ({ status: 500 })) }));

    expect(host.querySelector('base-message')?.textContent).toContain('words for the error');
  });
});

describe('one definition', () => {
  it('starts with its last change, in words', () => {
    const { host, mark, get } = open({ kind: 'form', id: 'o1' });

    expect(get).toHaveBeenCalledWith(`${MODEL}/form/o1/diff`, { from: '2', to: '3' });
    const changes = [...mark('definition-changes')!.querySelectorAll('li')].map(li => ['.badge', 'code', '.row-note'].map(part => li.querySelector(part)?.textContent));
    expect(changes).toEqual([['metadataExplorer.change.changed', '/name', 'Name 3'], ['metadataExplorer.change.removed', '/old', undefined]]);
    expect([...mark('definition-text')!.querySelectorAll('pre')].map(pre => JSON.parse(pre.textContent!))).toEqual([{ name: 'Name 2' }, { name: 'Name 3' }]);
    expect(mark('definition-versions')?.textContent).toContain('name of u1');
    expect(host.querySelector('[data-editor]')?.getAttribute('href')).toBe('/xrm/admin/forms/o1/design');
  });

  it('says what publishing the draft would meet, and who uses it', () => {
    const { mark } = open({ kind: 'form', id: 'o1' });

    expect([...mark('publish-stops')!.querySelectorAll('li')].map(li => li.textContent)).toEqual(['old is not a field', 'the eval suite has not passed']);
    expect(mark('publish-warnings')?.textContent).toContain('No Arabic name');
    // Two places in one page are one page.
    expect([...mark('publish-used')!.querySelectorAll('.chip')].map(chip => chip.textContent)).toEqual(['Page 1', 'Navigation 1']);
    expect([mark('publish-ready'), mark('publish-access'), mark('publish-tests')]).toEqual([null, null, null]);
  });

  it('runs the customer tests a draft can affect when asked', () => {
    const post = vi.fn(() => of({ tests: [
      { id: 't1', name: 'Discount needs approval', blocking: true, passed: false, failures: ['deal d.status is open'] },
      { id: 't2', name: 'Lead gets an owner', blocking: false, passed: true, failures: [] },
    ] }));
    const { fixture, mark } = open({ kind: 'form', id: 'o1' }, answers(), post);
    mark('publish-tests-run')!.click();
    fixture.detectChanges();

    expect(post).toHaveBeenCalledWith(`${MODEL}/form/o1/validate`, { doc: { name: 'Name 3' }, run_tests: true });
    const [failed, passed] = [...mark('publish-tests')!.querySelectorAll('li')].map(li => li.textContent);
    expect(failed).toContain('metadataExplorer.check.failed');
    expect(failed).toContain('metadataExplorer.check.mustPass');
    expect(failed).toContain('deal d.status is open');
    expect(passed).toContain('metadataExplorer.check.passed');
  });

  it('checks nothing where nothing waits to be published', () => {
    const { host, get } = open({ kind: 'navigation', id: 'a1' });

    expect(host.querySelector('xrm-publish-check')).toBeNull();
    expect(get.mock.calls.some(([path]) => path.endsWith('/impact'))).toBe(false);
  });

  it('compares any two versions', () => {
    const { fixture, host, get } = open({ kind: 'form', id: 'o1' });
    const from = host.querySelector<HTMLSelectElement>('[data-from]')!;
    from.value = '1';
    from.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(get).toHaveBeenLastCalledWith(`${MODEL}/form/o1/versions/1`);
    expect(get).toHaveBeenCalledWith(`${MODEL}/form/o1/diff`, { from: '1', to: '3' });
  });

  it('names the menu entries of an app that nobody opens', () => {
    const { host } = open({ kind: 'navigation', id: 'a1' });

    const note = host.querySelector('[data-unused-items]')?.textContent;
    expect(note).toContain('Sales/Old quotes');
    expect(note).not.toContain('Sales/Deals');
    expect(host.textContent).toContain('metadataExplorer.onlyOne');
  });

  it('asks how often a menu is used only for an app', () => {
    const { get } = open({ kind: 'form', id: 'o1' });

    expect(get.mock.calls.some(([path]) => path.endsWith('/usage'))).toBe(false);
  });
});
