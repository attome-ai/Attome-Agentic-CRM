import type { EntityRecord } from '@attome/xrm';
import type { EntityRecordResponse, EntityService } from '@attome/xrm/core/entity/data';
import { Observable, map, of, switchMap } from 'rxjs';

/**
 * Changes a record of a list. The change names the version it was made on, so
 * it never overwrites somebody else's; a list whose query leaves the version
 * out reads it first. With `merge` only a change to the same field is refused.
 */
export function saveRow(
  entities: EntityService, entity: string, record: Pick<EntityRecord, 'id' | 'row_version'>, change: Record<string, unknown>, merge = false,
): Observable<EntityRecordResponse> {
  const version = record.row_version ? of(record.row_version) : entities.get(entity, record.id).pipe(map(now => now.row_version));
  return version.pipe(switchMap(now => entities.update(entity, record.id, change, now, { mergeAttributes: merge })));
}
