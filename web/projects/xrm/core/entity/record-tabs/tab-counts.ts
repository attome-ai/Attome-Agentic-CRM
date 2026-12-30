import type { EntityService, RecordTabId } from '@attome/xrm/core/entity/data';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';

/** The tabs that list records of one type about the record, and that type. */
const HELD: Readonly<Partial<Record<RecordTabId, string>>> = {
  activities: 'activity', communications: 'communication', documents: 'attome_document', notes: 'note',
};

/** Whether a tab's name can say how many there are in it. */
export function isCounted(tab: string): boolean {
  return tab in HELD;
}

/** Whether something counted may be added in a tab, or go from the record there. */
export function changesCounts(tab: string): boolean {
  return isCounted(tab) || tab === 'timeline' || tab === 'convert';
}

/**
 * How many there are in each of `tabs` that lists something about the record.
 * An empty one is left out, and so is one whose records this person may not
 * read or this deployment does not have.
 */
export function tabCounts(entities: Pick<EntityService, 'list'>, entity: string, id: string, tabs: readonly string[]): Observable<ReadonlyMap<string, number>> {
  const filters = [{ field: 'entity_name', op: 'eq' as const, value: entity }, { field: 'record_id', op: 'eq' as const, value: id }];
  const counts = tabs.filter(isCounted).map(tab => entities.list(HELD[tab as RecordTabId]!, { filters, limit: 1 }).pipe(
    map(found => [tab, found.meta.total] as const),
    catchError(() => of([tab, 0] as const)),
  ));
  return counts.length ? forkJoin(counts).pipe(map(all => new Map(all.filter(([, count]) => count > 0)))) : of(new Map());
}
