import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { ViewAdminService } from '@attome/xrm/core/query/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listProviders, openedList, testAnswer, testColumn, testField, testView } from '../../../testing/list';
import { OwnViews } from './own-views';

describe('OwnViews', () => {
  const service = {
    listAvailable: () => of([testView(), testView({ id: 'mine', name: 'Hot', scope: 'personal', is_mine: true, is_default: false })]),
    createMine: vi.fn((body: { name: string; view_metadata?: unknown }) => of({ ...body, id: 'v9', scope: 'personal' })),
    share: vi.fn(() => of({})), deleteMine: vi.fn(() => of({})),
  };
  const dialogs = { prompt: vi.fn(async () => ' Late deals ' as string | null), confirm: vi.fn(async () => true), error: vi.fn(async () => undefined) };

  beforeEach(() => vi.clearAllMocks());

  function setUp() {
    const list = { fields: [testField('due_date', 'date')], columns: [testColumn('due_date', 'date')] };
    TestBed.configureTestingModule({
      providers: [
        ...listProviders(list).providers, OwnViews, { provide: ViewAdminService, useValue: service }, { provide: DialogService, useValue: dialogs },
      ],
    });
    const query = openedList();
    query.take(testAnswer(list));
    return { query, own: TestBed.inject(OwnViews) };
  }

  it('keeps what the list shows under a name, and shows it', async () => {
    const { query, own } = setUp();
    query.narrow([{ field: 'due_date', operator: 'before_today' }]);
    await own.save(query);
    expect(service.createMine).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Late deals', entity: 'deal', sql_query_ref: 'q1', kind: 'list', view_metadata: { filters: [{ field: 'due_date', op: 'lt', value: '@today' }] },
    }));
    expect(query.view()?.id).toBe('v9');
    dialogs.prompt.mockResolvedValueOnce(null);
    await own.save(query);
    expect(service.createMine).toHaveBeenCalledTimes(1);
  });

  it('goes back to the usual view when one\'s own is deleted', async () => {
    const { query, own } = setUp();
    query.choose('mine');
    await own.remove(query);
    expect(service.deleteMine).toHaveBeenCalledWith('mine');
    expect(query.view()?.id).toBe('v1');
    expect(query.views()?.some(view => view.id === 'mine')).toBe(false);
  });

  it('says why a view could not be shared', async () => {
    const { query, own } = setUp();
    query.choose('mine');
    service.share.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden' })));
    await own.share(query);
    expect(dialogs.error).toHaveBeenCalledWith({ title: 'recordList.failed', message: 'words for the error' });
    expect(own.busy()).toBe(false);
  });
});
