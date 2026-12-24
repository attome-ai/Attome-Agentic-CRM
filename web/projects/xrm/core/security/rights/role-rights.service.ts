import { Injectable, inject } from '@angular/core';
import { type Observable, concat, forkJoin, map, of, toArray } from 'rxjs';

import { type RoleGrantItem, SecurityAdminService } from '../security-admin.service';
import type { Granted, Levels, Rights } from './levels';
import type { RightsChange } from './type-rights.component';

/** What one role allows, read from the lists the server keeps, and how a change of it is saved. */
@Injectable({ providedIn: 'root' })
export class RoleRightsService {
  private readonly service = inject(SecurityAdminService);

  read(role: string): Observable<Rights> {
    return forkJoin({
      grants: this.service.listRoleGrants(),
      levels: this.service.listEntityAccessGrants(),
      bulk: this.service.roleBulkMode(role),
    }).pipe(map(({ grants, levels, bulk }) => ({
      granted: new Map<string, Granted>(grants.filter(one => one.role_id === role).map((one: RoleGrantItem) => [one.privilege_key, { id: one.id, conditions: one.condition_count }])),
      levels: new Map<string, Levels>(levels.filter(one => one.role_id === role).map(one => [one.entity, one])),
      follows: bulk.mode === 'legacy',
    })));
  }

  /** One request after the other, so that each finds the role as the last one left it. */
  save(role: string, rights: Rights, change: RightsChange): Observable<unknown> {
    const levels = change.levels;
    return concat(
      ...change.add.map(code => this.service.createRoleGrant({ role_id: role, privilege_key: code })),
      ...change.remove.map(code => this.drop(rights, code)),
      levels ? this.service.upsertEntityAccessGrant({ ...onlyLevels(levels), role_id: role, entity: change.entity }) : of(null),
    ).pipe(toArray());
  }

  turn(role: string, rights: Rights, code: string, on: boolean): Observable<unknown> {
    return on ? this.service.createRoleGrant({ role_id: role, privilege_key: code }) : this.drop(rights, code);
  }

  private drop(rights: Rights, code: string): Observable<unknown> {
    const grant = rights.granted.get(code);
    return grant ? this.service.deleteRoleGrant(grant.id) : of(null);
  }
}

/** The levels alone: a stored row also carries its own id and names. */
export function onlyLevels(levels: Levels): Levels {
  return Object.fromEntries(Object.entries(levels).filter(([key]) => /_(?:access_level|owner_visible|owner_subtree|bu_children)$/.test(key))) as unknown as Levels;
}
