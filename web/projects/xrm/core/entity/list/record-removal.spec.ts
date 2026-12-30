import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { RecordRemoval } from './record-removal';

describe('RecordRemoval', () => {
  const impact = { blocked_by: [] as unknown[], cascades: [] as unknown[], reason_required: false };
  const entities = {
    deleteImpact: vi.fn(() => of({ ...impact })), delete: vi.fn((_e: string, _id: string, _o: { operationId: string; reason?: string }) => of({})),
    restoreOperation: vi.fn(() => of({ restored: 2, failed: [] as unknown[] })), restore: vi.fn(() => of({})), hardDelete: vi.fn(() => of({})),
  };
  const dialogs = { confirm: vi.fn(async (_ask: { message: string }) => true), prompt: vi.fn(async () => ' double entry ' as string | null), error: vi.fn(async (_say: { message: string }) => undefined) };
  let removal: RecordRemoval;

  it('says so when it cannot tell what goes along', async () => {
    entities.deleteImpact.mockReturnValueOnce(throwError(() => ({ kind: 'internal' })) as never);
    await removal.remove('deal', ['d1']);
    expect(dialogs.confirm.mock.calls[0][0].message).toContain('recordList.delete.unchecked');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(impact, { blocked_by: [], cascades: [], reason_required: false });
    TestBed.configureTestingModule({
      providers: [...pageProviders({}), RecordRemoval, { provide: EntityService, useValue: entities }, { provide: DialogService, useValue: dialogs }],
    });
    removal = TestBed.inject(RecordRemoval);
  });

  it('deletes under one operation, so Undo brings everything back', async () => {
    expect(await removal.remove('deal', ['a', 'b'])).toBe(true);
    const operations = entities.delete.mock.calls.map(call => call[2].operationId);
    expect(new Set(operations).size).toBe(1);
    expect(removal.offer()).toEqual({ operation: operations[0], count: 2 });
    expect(await removal.undo()).toBe(true);
    expect(entities.restoreOperation).toHaveBeenCalledWith(operations[0]);
    expect(removal.offer()).toBeNull();
  });

  // negative: nothing is deleted while other records need it.
  it('says what holds a record, and deletes nothing', async () => {
    impact.blocked_by = [{ entity: 'invoice', count: 3 }];
    expect(await removal.remove('deal', ['a'])).toBe(false);
    expect(entities.delete).not.toHaveBeenCalled();
    expect(dialogs.error.mock.calls[0][0].message).toBe('recordList.delete.blocked 3 invoice');
  });

  it('says what goes with it before it asks', async () => {
    impact.cascades = [{ entity: 'quote', count: 2 }];
    dialogs.confirm.mockResolvedValueOnce(false);
    expect(await removal.remove('deal', ['a'])).toBe(false);
    expect(dialogs.confirm.mock.calls[0][0].message).toContain('recordList.delete.cascades 2 quote');
    expect(entities.delete).not.toHaveBeenCalled();
  });

  it('asks for a reason where one is needed, and sends it', async () => {
    impact.reason_required = true;
    await removal.remove('deal', ['a']);
    expect(entities.delete.mock.calls[0][2].reason).toBe('double entry');
    dialogs.prompt.mockResolvedValueOnce(null);
    expect(await removal.remove('deal', ['b'])).toBe(false);
  });

  it('says once what failed, and counts what worked', async () => {
    entities.delete.mockImplementation((_e, id) => (id === 'a' ? throwError(() => ({ kind: 'forbidden' })) : of({})));
    expect(await removal.remove('deal', ['a', 'b', 'c'])).toBe(true);
    expect(dialogs.error).toHaveBeenCalledTimes(1);
    expect(dialogs.error.mock.calls[0][0].message).toBe('recordList.someFailed 1 1 words for the error');
    expect(removal.offer()?.count).toBe(2);
    expect(removal.busy()).toBe(false);
  });

  it('asks before something goes for good, and not before it comes back', async () => {
    dialogs.confirm.mockResolvedValueOnce(false);
    expect(await removal.removeForGood('deal', ['a'])).toBe(false);
    expect(entities.hardDelete).not.toHaveBeenCalled();
    expect(await removal.restore('deal', ['a'])).toBe(true);
    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
  });
});
