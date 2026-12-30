import type { EntityService } from '@attome/xrm/core/entity/data';
import { NEVER, firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { changesCounts, isCounted, tabCounts } from './tab-counts';

describe('how many there are in a record\'s tabs', () => {
  it('asks only for the tabs that list something, and leaves out what is empty or refused', async () => {
    const totals: Record<string, number> = { activity: 3, communication: 0 };
    const list = vi.fn((entity: string) => entity in totals ? of({ data: [], meta: { total: totals[entity], limit: 1, offset: 0 } }) : throwError(() => ({ status: 403 })));
    const counts = await firstValueFrom(tabCounts({ list } as unknown as EntityService, 'quote', 'q1', ['activities', 'communications', 'documents', 'timeline', 'details']));
    expect([...counts]).toEqual([['activities', 3]]);
    expect(list.mock.calls.map(([entity]) => entity)).toEqual(['activity', 'communication', 'attome_document']);
    expect(list).toHaveBeenCalledWith('activity', { limit: 1, filters: [{ field: 'entity_name', op: 'eq', value: 'quote' }, { field: 'record_id', op: 'eq', value: 'q1' }] });
  });

  it('asks nothing for a record without such a tab', async () => {
    const list = vi.fn(() => NEVER);
    expect((await firstValueFrom(tabCounts({ list } as unknown as EntityService, 'quote', 'q1', ['details', 'history']))).size).toBe(0);
    expect(list).not.toHaveBeenCalled();
  });

  it('knows which tabs those are', () => {
    expect(['activities', 'communications', 'documents', 'notes', 'timeline', 'plan-0'].map(isCounted)).toEqual([true, true, true, true, false, false]);
    // A note is also written in the timeline, and a converted lead's activities go to the contact.
    expect(['notes', 'timeline', 'convert', 'history', 'plan-0'].map(changesCounts)).toEqual([true, true, true, false, false]);
  });
});
