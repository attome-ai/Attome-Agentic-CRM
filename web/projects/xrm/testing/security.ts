import { type AdminPageOptions, TYPES, adminPage } from './admin';

export { TYPES };

/** The usual permissions of two record types, and two permissions of other kinds. */
export const PRIVILEGES = [
  ...TYPES.flatMap(type => ['read', 'create', 'update', 'delete', 'bulk', 'share', 'hard_delete'].map(verb => `${type.logicalname}.${verb}`)), 'system.admin', 'invoice.issue',
].map((key, at) => ({ id: `v${at}`, key, name: key }));
export const ROLES = [
  { id: 'r1', name: 'Sales', description: 'Sells', ip_allowlist: null, owner_layer: 'project', position_hierarchy_enabled: false, row_version: 1 },
  { id: 'r2', name: 'Support', description: null, ip_allowlist: null, owner_layer: 'project', position_hierarchy_enabled: false, row_version: 1 },
];

/** A stand-in for the administration of access: `answers` by what follows `/api/v1/admin/security/`. */
export function securityPage(answers: Record<string, unknown>, options: AdminPageOptions = {}) {
  return adminPage('/api/v1/admin/security/', {
    privileges: PRIVILEGES, roles: ROLES, 'roles/r1/bulk-fields': { mode: 'listed' }, 'roles/r2/bulk-fields': { mode: 'listed' }, 'role-grants': [], 'role-entity-access': [], ...answers,
  }, options);
}
