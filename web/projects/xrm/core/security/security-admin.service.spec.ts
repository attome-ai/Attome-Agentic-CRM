import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TestBed } from '@angular/core/testing';
import { SdkService } from '@attome/base';
import { RecordSharingService } from '@attome/xrm/core/entity';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';

import { SecurityAdminService } from './security-admin.service';

type Paths = Record<string, Record<string, unknown>>;
/** What the server offers, from its own description. */
const { paths } = JSON.parse(readFileSync(resolve(process.cwd(), '../openapi.json'), 'utf8')) as { paths: Paths };

interface Asked { verb: string; path: string; body?: unknown; more?: unknown }

/** Whether the server has such a route: `{id}` stands for one part of the address. */
function offered({ verb, path }: Asked): boolean {
  const parts = path.split('/');
  return Object.entries(paths).some(([known, verbs]) => {
    const names = known.split('/');
    return verb in verbs && names.length === parts.length && names.every((name, at) => (/^\{.+\}$/.test(name) ? /^[a-z]+-\d$/.test(parts[at]) : name === parts[at]));
  });
}

/**
 * A wrong address here would not fail on screen: it would give or take the
 * wrong access. So every request of the service is made once and looked up in
 * the server's own list of routes.
 */
describe('what the administration of access asks for', () => {
  let asked: Asked[];
  let service: SecurityAdminService;

  beforeEach(() => {
    asked = [];
    const note = (verb: string) => (path: string, about: { body?: unknown; query?: unknown; ifMatch?: unknown } = {}) => {
      asked.push({ verb, path, body: about.body, more: about.query ?? about.ifMatch });
      return of(null);
    };
    const sdk = { get: note('get'), post: note('post'), put: note('put'), patch: note('patch'), delete: note('delete'), getAllPages: (path: string, query?: unknown) => note('get')(path, { query }) };
    TestBed.configureTestingModule({ providers: [{ provide: SdkService, useValue: sdk }, RecordSharingService] });
    service = TestBed.inject(SecurityAdminService);
  });

  const methods = Object.getOwnPropertyNames(SecurityAdminService.prototype).filter(name => name !== 'constructor') as (keyof SecurityAdminService)[];

  it.each(methods)('%s asks a route the server has', name => {
    (service[name] as (...parts: unknown[]) => unknown).call(service, 'part-1', 'part-2', 'part-3');
    expect(asked).toHaveLength(1);
    expect(asked[0], JSON.stringify(asked[0])).toSatisfy(offered);
  });

  it('names what is given and to whom', () => {
    service.assignFieldProfile('part-1', 'role-1');
    service.addPermissionSetPrivilege('part-1', 'invoice.issue');
    service.updateRolePositionHierarchy('role-1', true);
    service.installRoleTemplate('sales.rep', 'Sales');
    expect(asked.map(one => one.body)).toEqual([{ role_id: 'role-1' }, { privilege_key: 'invoice.issue' }, { position_hierarchy_enabled: true }, { name: 'Sales' }]);
  });

  it('sends the version a change is based on', () => {
    service.updatePermissionSet('part-1', { description: 'x' }, 7);
    service.updateOidcProvider('part-1', { enabled: false } as never, 3);
    expect(asked.map(one => one.more)).toEqual([7, 3]);
  });

  it('asks for the people of one role, and for all of them otherwise', () => {
    service.mfaCoverage({ roleId: 'role-1', missingOnly: true });
    service.mfaCoverage();
    service.listSessions('role-1', 2);
    service.listSessions();
    expect(asked.map(one => one.more)).toEqual([{ role_id: 'role-1', missing_only: 'true' }, {}, { page: '2', page_size: '50', role_id: 'role-1' }, { page: '1', page_size: '50' }]);
  });
});
