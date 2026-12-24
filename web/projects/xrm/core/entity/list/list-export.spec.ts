import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { BulkJobRunner } from '@attome/xrm/core/entity/shared';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, openedList, testAnswer, testView } from '../../../testing/list';
import { ListExport } from './list-export';
import { WHOLE_LIST } from './list-query';

describe('ListExport', () => {
  const file = { status: 'completed', download_url: 'https://files.test/x', row_count: 2 };
  const exportRecords = vi.fn((..._args: unknown[]) => of({ id: 'x1' }));
  const dialogs = { confirm: vi.fn(async () => true), error: vi.fn(async (_say: { message: string }) => undefined) };
  let opened: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(file, { status: 'completed', row_count: 2 });
    opened = vi.spyOn(window, 'open').mockReturnValue(null);
  });
  afterEach(() => opened.mockRestore());

  function setUp(list: TestList) {
    const { providers } = listProviders(list, { exportRecords, exportStatus: () => of(file) });
    TestBed.configureTestingModule({
      providers: [...providers, ListExport, { provide: DialogService, useValue: dialogs }, { provide: BulkJobRunner, useValue: { poll: (read: () => unknown) => read() } }],
    });
    const query = openedList();
    query.take(testAnswer(list));
    return { query, files: TestBed.inject(ListExport) };
  }

  // regression: a file ignored the search and what the view leaves out by itself.
  it('writes exactly the records the list shows', async () => {
    const { query, files } = setUp({ rows: [{ id: 'a' }, { id: 'b' }] });
    await files.run(query, 'xlsx', true);
    expect(exportRecords).toHaveBeenCalledWith('deal', 'xlsx', [], [{ field: 'id', op: 'in', value: ['a', 'b'] }], { labels: true });
    expect(opened).toHaveBeenCalledWith('https://files.test/x', '_blank', 'noopener');
    expect(dialogs.error).not.toHaveBeenCalled();
  });

  it('asks first when a long list was searched, and says when the file holds more', async () => {
    file.row_count = WHOLE_LIST + 5;
    const { query, files } = setUp({ rows: [{ id: 'a' }], total: WHOLE_LIST + 1 });
    query.search('acme');
    query.narrow([{ field: 'name', operator: 'contains', value: 'x' }]);
    dialogs.confirm.mockResolvedValueOnce(false);
    await files.run(query, 'csv', false);
    expect(exportRecords).not.toHaveBeenCalled();
    await files.run(query, 'csv', false);
    expect(exportRecords).toHaveBeenCalledWith('deal', 'csv', [], [{ field: 'name', op: 'contains', value: 'x' }], { labels: false });
    expect(dialogs.error.mock.calls[0][0].message).toBe('recordList.export.differs 2,005 2,001');
  });

  it('says that no file came, and is ready for another try', async () => {
    file.status = 'failed';
    const { query, files } = setUp({ rows: [{ id: 'a' }] });
    await files.run(query, 'csv', false);
    expect(dialogs.error.mock.calls[0][0].message).toBe('recordList.export.failed');
    expect(opened).not.toHaveBeenCalled();
    expect(files.busy()).toBe(false);
  });

  // regression: the records behind a value on a dashboard were asked for as a file that never came.
  it('writes the records that conditions name, with their headings', async () => {
    const { files } = setUp({});
    await files.save('deal', 'csv', [{ field: 'status', op: 'eq', value: 'won' }], 2);

    expect(exportRecords).toHaveBeenCalledWith('deal', 'csv', [], [{ field: 'status', op: 'eq', value: 'won' }], { labels: true });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(dialogs.error).not.toHaveBeenCalled();
  });

  it('is not offered for a chart or for records of several types', () => {
    expect(setUp({ views: [testView({ kind: 'chart' })] }).files.offered(openedList())).toBe(false);
    TestBed.resetTestingModule();
    const mixed = setUp({ metadata: { entity_logical_name: null } });
    expect(mixed.files.offered(mixed.query)).toBe(false);
  });
});
