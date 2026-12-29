import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testChoice, testField, testLink } from '../../../../testing/list';
import { pageProviders } from '../../../../testing/page-providers';
import { AddColumnComponent } from '@attome/xrm/core/query/parts';
import { QueryBuilderComponent } from './query-builder.component';

const SPEC = {
  entity: 'opportunity', where: { kind: 'compare', field: 'stage', op: 'eq', value: 'won' }, select: ['name', 'account_ref.city'], page_size: 50,
};

describe('query builder (A14-T3)', () => {
  let post: ReturnType<typeof vi.fn>;
  let patch: ReturnType<typeof vi.fn>;
  let layer = 'project';
  let stored: Record<string, unknown> = SPEC;
  const prompt = vi.fn(async () => 'Won by month' as string | null);

  const schemas: Record<string, object> = {
    opportunity: { id: 'e-opp', name: 'Opportunity', plural_name: 'Opportunities', fields: [
      testField('name'), testField('amount', 'currency'), testField('closed_on', 'date'), testChoice('stage', ['won', 'lost']), testLink('account_ref', 'account'),
    ], relationships: [] },
    account: { id: 'e-acc', name: 'Account', plural_name: 'Accounts', fields: [testField('city')], relationships: [] },
  };
  const get = vi.fn((path: string) => {
    if (path.startsWith('/api/v1/schema/')) return of(schemas[path.split('/').at(-1)!]);
    if (path === '/api/v1/admin/queries/q1') {
      return of({ id: 'q1', name: 'Won deals', sql_query: '', query_spec: stored, entity_logical_name: 'e-opp', is_report: false, owner_layer: layer });
    }
    if (path === '/api/v1/admin/entities') return of([{ id: 'e-opp', logicalname: 'opportunity', name: 'Opportunity' }]);
    if (path === '/api/v1/admin/entities/e-opp') return of({ id: 'e-opp', attributes: [{ logicalname: 'amount', is_sortable: true }, { logicalname: 'name', is_sortable: false }] });
    return of([]);
  });

  beforeEach(() => {
    layer = 'project';
    stored = SPEC;
    get.mockClear();
    prompt.mockClear();
    post = vi.fn((path: string) => {
      if (path.includes('search.parse_filter')) {
        return of({ status: 'completed', result: { status: 'parsed', filter: { entity: 'opportunity', where: { kind: 'and', all: [
          { kind: 'compare', field: 'stage', op: 'eq', value: 'won' }, { kind: 'compare', field: 'amount', op: 'gt', value: 1000 },
        ] } } } });
      }
      if (path === '/api/v1/query/run') return of({ groups: [{ keys: { closed_on: '2026-10-01' }, values: { sum_amount: 3200 } }] });
      return of({ id: 'q9', name: 'Won by month', sql_query: '', query_spec: {}, owner_layer: 'project' });
    });
    patch = vi.fn(() => of({ id: 'q1', name: 'Won deals', sql_query: '', query_spec: stored, owner_layer: 'project' }));
    TestBed.configureTestingModule({
      imports: [QueryBuilderComponent],
      providers: [...pageProviders({ get, getAllPages: get, post, patch }), { provide: DialogService, useValue: { prompt } }],
    });
  });

  async function open(inputs: { id?: string; copy?: string } = {}) {
    const fixture = TestBed.createComponent(QueryBuilderComponent);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    return { fixture, builder: fixture.componentInstance, el, settle: async () => { await fixture.whenStable(); fixture.detectChanges(); } };
  }

  it('suggests a query from a sentence and changes nothing until it is taken', async () => {
    const { builder, el, settle } = await open();
    builder.sentence.set('won deals over 1000');
    void builder.ask();
    await settle();
    expect(post).toHaveBeenCalledWith('/api/v1/actions/search.parse_filter/invoke', { args: { query: 'won deals over 1000' } });
    expect(el.querySelectorAll('[data-testid="qb-proposal"] li')).toHaveLength(2);
    expect(builder.state().entity).toBe('');

    el.querySelector<HTMLButtonElement>('[data-testid="qb-apply"]')!.click();
    await settle();
    expect(builder.state()).toMatchObject({ entity: 'opportunity', conditions: [{ field: 'stage' }, { field: 'amount' }] });
    expect(el.querySelectorAll('[data-testid="filter-condition"]')).toHaveLength(2);
  });

  it('adds up by month, shows the result in words and saves it under a name', async () => {
    const { builder, el, settle } = await open();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await builder.pickType('opportunity');
    builder.addGroup();
    builder.setGroup(0, { field: 'closed_on', bucket: 'month' });
    builder.addAggregate();
    builder.setAggregate(0, { func: 'sum', field: 'amount' });
    builder.run();
    await settle();
    const spec = { entity: 'opportunity', group_by: [{ field: 'closed_on', bucket: 'month' }], aggregates: [{ func: 'sum', field: 'amount', alias: 'sum_amount' }] };
    expect(post).toHaveBeenCalledWith('/api/v1/query/run', { spec });
    const rows = el.querySelector('[data-testid="qb-rows"]')!;
    expect(rows.textContent).toContain('Oct 2026');
    expect(rows.textContent).toContain('3,200');

    await builder.save();
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/queries', { name: 'Won by month', query_spec: spec });
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/queries/builder'], { queryParams: { id: 'q9' }, replaceUrl: true });
  });

  it('sorts by what the server keeps an order for, or by a group and its figures', async () => {
    const { builder } = await open();
    await builder.pickType('opportunity');
    expect(builder.sortable().map(one => one.name)).toEqual(['amount', 'created_at', 'modified_at']);
    builder.update({ sortField: 'amount' });
    builder.addAggregate();
    expect(builder.sortable().map(one => one.name)).toEqual(['count']);
    // The order it had is not one of a table of totals.
    expect(builder.state().sortField).toBe('');
  });

  it('opens a saved query with its columns in words, and saves the change to it', async () => {
    const { builder, el, settle } = await open({ id: 'q1' });
    expect([...el.querySelectorAll('[data-testid="qb-columns"] [data-column]')].map(one => one.textContent?.trim())).toEqual(['name', 'account_ref \u203a city']);
    builder.dropColumn('name');
    await builder.save();
    await settle();
    expect(patch).toHaveBeenCalledWith('/api/v1/admin/queries/q1', { query_spec: { ...SPEC, select: ['account_ref.city'] } });
    expect(prompt).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="qb-saved"]')).not.toBeNull();
  });

  it('adds a column through the picker', async () => {
    const { fixture, builder, settle } = await open({ id: 'q1' });
    const picker = fixture.debugElement.query(By.directive(AddColumnComponent)).componentInstance as AddColumnComponent;
    picker.take({ value: 'amount', label: 'amount' });
    await settle();
    expect(builder.state().select).toEqual(['name', 'account_ref.city', 'amount']);
  });

  it('only shows a query that came with an app, and offers a copy', async () => {
    layer = 'product';
    const { el } = await open({ id: 'q1' });
    expect(el.querySelector('[data-testid="qb-save"]')).toBeNull();
    expect(el.querySelector('fieldset.bare')!.matches(':disabled')).toBe(true);
    expect(el.querySelector('a[href*="copy=q1"]')).not.toBeNull();
  });

  it('says so when a query does more than the page can show', async () => {
    stored = { ...SPEC, having: { kind: 'compare', field: 'x', op: 'gt', value: 1 } };
    const { el } = await open({ id: 'q1' });
    expect(el.textContent).toContain('queryBuilder.tooRich');
    expect(el.querySelector('fieldset')).toBeNull();
  });
});
