import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AvailableView, ViewAdminService } from '@attome/xrm/core/query/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Subject, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { TestList, listProviders, openedList, testAnswer, testChoice, testColumn, testField, testView } from '../../../testing/list';
import { ListQuery } from './list-query';

const OPEN = testView({
  id: 'open', name: 'Open deals',
  view_metadata: { filters: [{ field: 'stage', op: 'eq', value: 'open' }], sort: '-close_date', mobile: { card_title: 'name' } },
});
const BOARD = testView({ id: 'board', kind: 'kanban', is_default: false });
const RELATED = testView({ id: 'inside', name: 'Deals (Related)', is_default: false });
const LIST: TestList = {
  views: [testView({ id: 'all', is_default: false }), OPEN, BOARD, RELATED],
  fields: [testField('name'), testChoice('stage', ['open', 'won']), testField('close_date', 'date')],
  columns: [testColumn('id', 'text', { is_visible: false }), testColumn('name'), testColumn('stage', 'choice'), testColumn('close_date', 'date', { is_visible: false })],
  rows: [{ id: 'r1', name: 'Acme', stage: 'open' }],
};

describe('ListQuery', () => {
  function setUp(list: TestList = LIST) {
    const { providers } = listProviders(list);
    TestBed.configureTestingModule({ providers: [...providers, provideRouter([{ path: '**', children: [] }])] });
  }

  it('starts with the view everybody starts with, its conditions and its order', () => {
    setUp();
    const query = openedList();
    expect(query.view()?.id).toBe('open');
    expect(query.conditions()).toEqual([{ field: 'stage', operator: 'eq', value: ['open'] }]);
    expect(query.request()).toMatchObject({
      entity: 'deal', view: 'open', filters: [{ field: 'stage', op: 'eq', value: 'open' }], sort: { field: 'close_date', descending: true }, page: 1,
    });
    expect(query.kinds()).toEqual(['list', 'kanban']);
  });

  it('keeps the view made for lists inside a record to those lists', () => {
    setUp();
    const query = openedList();
    expect(query.views()?.map(view => view.id)).toEqual(['all', 'open', 'board']);
    query.fixed.set([{ field: 'account_ref', op: 'eq', value: 'a1' }]);
    query.open('deal');
    expect(query.view()?.id).toBe('inside');
    expect(query.filters()).toEqual([{ field: 'account_ref', op: 'eq', value: 'a1' }]);
  });

  it('keeps a search and a filter when the same records are shown another way', () => {
    setUp();
    const query = openedList();
    query.search('acme');
    query.narrow([{ field: 'name', operator: 'contains', value: 'x' }]);
    query.turnTo(3);
    query.showAs('kanban');
    expect(query.view()?.id).toBe('board');
    expect(query.asked()).toMatchObject({ search: 'acme', page: 1, conditions: [{ field: 'name', operator: 'contains', value: 'x' }] });
    // Another view brings its own conditions.
    query.choose('all');
    expect(query.asked()).toMatchObject({ search: 'acme', conditions: null });
    query.showAs('list', true);
    expect(query.asked().split).toBe(true);
  });

  it('takes a condition out, or everything', () => {
    setUp();
    const query = openedList();
    query.narrow([{ field: 'name', operator: 'contains', value: 'x' }, { field: 'stage', operator: 'is_null' }]);
    query.drop(query.conditions()[0]);
    expect(query.conditions()).toEqual([{ field: 'stage', operator: 'is_null' }]);
    query.search('acme');
    expect(query.narrowed()).toBe(true);
    query.clear();
    expect(query.narrowed()).toBe(false);
    expect(query.filters()).toEqual([]);
  });

  it('sorts by a column, then the other way round', () => {
    setUp();
    const query = openedList();
    query.sortBy('name');
    expect(query.sort()).toEqual({ field: 'name', descending: false });
    query.sortBy('name');
    expect(query.sort()).toEqual({ field: 'name', descending: true });
  });

  it('shows the picked columns, and always one', () => {
    setUp();
    const query = openedList();
    query.take(testAnswer(LIST));
    expect(query.offered().map(column => column.name)).toEqual(['name', 'stage', 'close_date']);
    expect(query.shown().map(column => column.name)).toEqual(['name', 'stage']);
    query.toggle('close_date');
    query.toggle('stage');
    expect(query.shown().map(column => column.name)).toEqual(['name', 'close_date']);
    query.toggle('close_date');
    query.toggle('name');
    expect(query.shown().map(column => column.name)).toEqual(['name']);
  });

  it('says what a view must keep to show the same again', () => {
    setUp();
    const query = openedList();
    query.take(testAnswer(LIST));
    query.toggle('stage');
    query.narrow([{ field: 'close_date', operator: 'this_month' }]);
    const { columns, metadata } = query.asSaved();
    expect(columns.map(column => [column.name, column.is_visible])).toEqual([['id', false], ['name', true], ['stage', false], ['close_date', false]]);
    expect(metadata).toEqual({
      filters: [{ field: 'close_date', op: 'eq', value: '@this_month' }], sort: '-close_date', mobile: { card_title: 'name' },
    });
  });

  // regression: a condition on a moment was asked as a day before the fields were known.
  it('waits for the fields before it asks with a condition', () => {
    setUp();
    const fields = new Subject<null>();
    TestBed.overrideProvider(EntityService, { useValue: { getSchema: () => fields } });
    const query = openedList();
    expect(query.request()).toBeNull();
    fields.error(new Error('no fields'));
    expect(query.request()).not.toBeNull();
  });

  it('says why there is no list', () => {
    setUp({ views: [] });
    expect(openedList().problem()).toBe('recordList.noViews');
  });

  it('says in words that the views could not be read', () => {
    setUp();
    TestBed.overrideProvider(ViewAdminService, { useValue: { listAvailable: () => throwError(() => ({ kind: 'network' })) } });
    expect(openedList().problem()).toBe('words for the error');
  });

  it('stands in the address, so Back and a sent link show the same', async () => {
    setUp();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/xrm/entity/deal/list?view=board&q=acme');
    const query = TestBed.inject(ListQuery);
    query.followAddress();
    query.open('deal');
    TestBed.tick();
    expect(query.view()?.id).toBe('board');
    expect(query.asked().search).toBe('acme');
    query.showAs('list');
    await settled(router);
    expect(router.url).toBe('/xrm/entity/deal/list?view=open&q=acme');
    query.narrow([]);
    await settled(router);
    expect(query.conditions()).toEqual([]);
    await router.navigateByUrl('/xrm/entity/deal/list');
    expect(query.asked()).toMatchObject({ view: null, search: '', conditions: null });
  });

  it('falls back to the usual view when an address names one that is gone', async () => {
    setUp();
    await TestBed.inject(Router).navigateByUrl('/xrm/entity/deal/list?view=gone');
    const query = TestBed.inject(ListQuery);
    query.followAddress();
    query.open('deal');
    expect((query.view() as AvailableView).id).toBe('open');
  });
});

/** Waits until the router has gone where it was sent. */
async function settled(router: Router): Promise<void> {
  while (router.currentNavigation()) await new Promise(resolve => setTimeout(resolve));
  await new Promise(resolve => setTimeout(resolve));
}
