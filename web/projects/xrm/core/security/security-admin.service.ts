import { inject, Injectable } from '@angular/core';
import { type ApiComponents, type Page, SdkService } from '@attome/base';
import { RecordSharingService } from '@attome/xrm/core/entity';
import type { Observable } from 'rxjs';

// Each type is the server's own, from the API description.
type Wire = ApiComponents['schemas'];

export type PrivilegeItem = Wire['PrivilegeItem'];
export type RoleItem = Wire['RoleItem'];
export type CreateRoleBody = Wire['CreateRoleBody'];
/** `position_hierarchy_enabled` is missing on purpose: turning it has a route of its own, because it changes at once what everybody with the role may do. */
export type UpdateRoleBody = Wire['UpdateRoleBody'];
export type RoleUserItem = Wire['RoleUserItem'];
export type RoleGrantItem = Wire['RoleGrantItem'];
export type CreateRoleGrantBody = Wire['CreateRoleGrantBody'];
export type RoleGrantConditionItem = Wire['RoleGrantConditionItem'];
export type CreateConditionBody = Wire['CreateConditionBody'];
/** How far a role reaches on one record type: 0 only what was shared, 1 a person's teams, 2 their organizations, 3 every record. A role without such a row reaches every record. */
export type RoleEntityAccessItem = Wire['RoleEntityAccessItem'];
export type UpsertEntityAccessGrantBody = Wire['UpsertEntityAccessGrantBody'];
export type UserRoleItem = Wire['UserRoleItem'];
export type AssignUserRoleBody = Wire['AssignUserRoleBody'];
/** Given at once, or waiting for a second administrator (`approval_pending`). */
export type AssignedRole = Wire['AssignUserRoleResponse'];
export type UserListItem = Wire['UserListItem'];
export type OrganizationMemberItem = Wire['OrganizationMemberItem'];
export type AddOrganizationMemberBody = Wire['AddOrganizationMemberBody'];

export type FieldSecurityProfileItem = Wire['FieldSecurityProfileItem'];
export type CreateFieldSecurityProfileBody = Wire['CreateFieldSecurityProfileBody'];
export type FieldSecurityProfileFieldItem = Wire['FieldSecurityProfileFieldItem'];
export type SetFieldProfileFieldBody = Wire['SetFieldProfileFieldBody'];

/** What a share allows; the server keeps it as text. */
export type ShareCapability = 'view' | 'action' | 'deny';
export type RecordShareItem = Wire['RecordShareItem'];
export type CreateRecordShareBody = Wire['CreateRecordShareBody'];
export type ReassignOwnerBody = Wire['ReassignOwnerBody'];
export type OwnerItem = Wire['OwnerItem'];
export type EntityDefaultShareItem = Wire['EntityDefaultShareItem'];
export type CreateEntityDefaultShareBody = Wire['CreateEntityDefaultShareBody'];

/** What somebody was given, beside what it comes to at this moment. */
export type EffectiveAccessPreview = Wire['EffectiveAccessPreview'];

export type PermissionSetItem = Wire['PermissionSetItem'];
export type PermissionSetDetail = Wire['PermissionSetDetail'];
export type CreatePermissionSetBody = Wire['CreatePermissionSetBody'];
export type UpdatePermissionSetBody = Wire['UpdatePermissionSetBody'];
export type SetEntityAccessItem = Wire['SetEntityAccessItem'];
export type PermissionSetAssignment = Wire['AssignmentItem'];
export type CreatePermissionSetAssignmentBody = Wire['CreateAssignmentBody'];
export type ConflictRule = Wire['ConflictRule'];
export type CreateConflictRuleBody = Wire['CreateConflictRuleBody'];
export type CurrentConflict = Wire['CurrentConflict'];
export type RoleTemplateItem = Wire['RoleTemplateItem'];
export type InstalledRole = Wire['InstalledRole'];

export type OidcProviderItem = Wire['OidcProviderItem'];
export type CreateOidcProviderBody = Wire['CreateOidcProviderBody'];
export type UpdateOidcProviderBody = Wire['UpdateOidcProviderBody'];
export type OidcPresetItem = Wire['OidcPresetItem'];
export type OidcDomainItem = Wire['OidcDomainItem'];
export type CreateOidcDomainBody = Wire['CreateOidcDomainBody'];
export type OidcGroupMappingItem = Wire['OidcGroupMappingItem'];
export type CreateOidcGroupMappingBody = Wire['CreateOidcGroupMappingBody'];
export type OidcProviderHealthItem = Wire['OidcProviderHealthItem'];
export type OidcTestStart = Wire['OidcTestStart'];

export type RoleAuthPolicy = Wire['RoleAuthPolicy'];
export type RoleAuthPolicyBody = Wire['RoleAuthPolicyBody'];
export type MfaCoverageRow = Wire['MfaCoverageRow'];
export type MfaCoverageSummary = Wire['MfaCoverageSummary'];
export type AdminSessionItem = Wire['AdminSessionItem'];
export type SessionsEnded = Wire['SessionsEnded'];

/** Every second step a role may allow, strongest first. */
export const MFA_FACTORS = ['passkey', 'push', 'totp', 'recovery', 'email', 'sms', 'whatsapp'] as const;
/** Codes sent by email or message: never enough for an administrator. */
export const WEAK_MFA_FACTORS: readonly string[] = ['email', 'sms', 'whatsapp'];
export const MFA_MODES = ['inherit', 'off', 'optional', 'required'] as const;

/** The features the advanced access pages belong to; all are off in a new deployment, so that it shows only roles. */
export const SECURITY_FLAGS = {
  permissionSets: 'security.permission_sets',
  roleConflicts:  'security.role_conflicts',
  grantEndDates:  'security.grant_end_dates',
  childUnits:     'security.child_units',
} as const;

const ROOT = '/api/v1/admin/security';
const part = encodeURIComponent;

/** Everything the administration of access asks the server for. */
@Injectable({ providedIn: 'root' })
export class SecurityAdminService {
  private readonly sdk = inject(SdkService);
  // The one client of the record share routes; the record form and the lists use it too.
  private readonly sharing = inject(RecordSharingService);

  // Roles and what they allow

  listPrivileges(): Observable<PrivilegeItem[]> { return this.sdk.getAllPages(`${ROOT}/privileges`); }
  listRoles(): Observable<RoleItem[]> { return this.sdk.getAllPages(`${ROOT}/roles`); }
  createRole(body: CreateRoleBody): Observable<RoleItem> { return this.sdk.post(`${ROOT}/roles`, { body }); }
  updateRole(id: string, body: UpdateRoleBody): Observable<RoleItem> { return this.sdk.patch(`${ROOT}/roles/${id}`, { body }); }
  updateRolePositionHierarchy(id: string, enabled: boolean): Observable<void> {
    return this.sdk.put(`${ROOT}/roles/${id}/position-hierarchy`, { body: { position_hierarchy_enabled: enabled } });
  }
  listRoleUsers(role: string): Observable<RoleUserItem[]> { return this.sdk.getAllPages(`${ROOT}/roles/${role}/users`); }
  /** The permissions of ALL roles. */
  listRoleGrants(): Observable<RoleGrantItem[]> { return this.sdk.getAllPages(`${ROOT}/role-grants`); }
  createRoleGrant(body: CreateRoleGrantBody): Observable<RoleGrantItem> { return this.sdk.post(`${ROOT}/role-grants`, { body }); }
  deleteRoleGrant(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/role-grants/${id}`); }
  listGrantConditions(grant: string): Observable<RoleGrantConditionItem[]> { return this.sdk.get(`${ROOT}/role-grants/${grant}/conditions`); }
  createGrantCondition(grant: string, body: CreateConditionBody): Observable<RoleGrantConditionItem> { return this.sdk.post(`${ROOT}/role-grants/${grant}/conditions`, { body }); }
  deleteGrantCondition(grant: string, condition: string): Observable<void> { return this.sdk.delete(`${ROOT}/role-grants/${grant}/conditions/${condition}`); }
  /** The levels of ALL roles. */
  listEntityAccessGrants(): Observable<RoleEntityAccessItem[]> { return this.sdk.getAllPages(`${ROOT}/role-entity-access`); }
  upsertEntityAccessGrant(body: UpsertEntityAccessGrantBody): Observable<RoleEntityAccessItem> { return this.sdk.post(`${ROOT}/role-entity-access`, { body }); }
  /** Whether a role has levels of its own for exporting and changing many (`listed`), or does both as far as it sees and changes (`legacy`). */
  roleBulkMode(role: string): Observable<{ mode: 'legacy' | 'listed' }> { return this.sdk.get(`${ROOT}/roles/${role}/bulk-fields`); }
  listRoleTemplates(): Observable<RoleTemplateItem[]> { return this.sdk.get(`${ROOT}/role-templates`); }
  installRoleTemplate(key: string, name: string | null): Observable<InstalledRole> { return this.sdk.post(`${ROOT}/role-templates/${part(key)}/install`, { body: { name } }); }

  // Protected fields

  listFieldProfiles(): Observable<FieldSecurityProfileItem[]> { return this.sdk.getAllPages(`${ROOT}/field-profiles`); }
  createFieldProfile(body: CreateFieldSecurityProfileBody): Observable<FieldSecurityProfileItem> { return this.sdk.post(`${ROOT}/field-profiles`, { body }); }
  listFieldProfileFields(profile: string): Observable<FieldSecurityProfileFieldItem[]> { return this.sdk.getAllPages(`${ROOT}/field-profiles/${profile}/fields`); }
  setFieldProfileField(profile: string, body: SetFieldProfileFieldBody): Observable<FieldSecurityProfileFieldItem> { return this.sdk.post(`${ROOT}/field-profiles/${profile}/fields`, { body }); }
  assignFieldProfile(profile: string, role: string): Observable<void> { return this.sdk.post(`${ROOT}/field-profiles/${profile}/assignments`, { body: { role_id: role } }); }
  unassignFieldProfile(profile: string, role: string): Observable<void> { return this.sdk.delete(`${ROOT}/field-profiles/${profile}/assignments/${role}`); }

  // People

  allUsers(): Observable<UserListItem[]> { return this.sdk.getAllPages(`${ROOT}/users`); }
  assignUserRole(user: string, body: AssignUserRoleBody): Observable<AssignedRole> { return this.sdk.post(`${ROOT}/users/${user}/roles`, { body }); }
  removeUserRole(user: string, role: string): Observable<void> { return this.sdk.delete(`${ROOT}/users/${user}/roles/${role}`); }
  addOrganizationMember(organization: string, body: AddOrganizationMemberBody): Observable<OrganizationMemberItem> { return this.sdk.post(`${ROOT}/organizations/${organization}/members`, { body }); }
  removeOrganizationMember(organization: string, user: string): Observable<void> { return this.sdk.delete(`${ROOT}/organizations/${organization}/members/${user}`); }
  effectiveAccessPreview(user: string): Observable<EffectiveAccessPreview> { return this.sdk.get(`${ROOT}/users/${user}/effective-access`); }

  // Shares

  listRecordShares(entity: string, record: string): Observable<RecordShareItem[]> { return this.sharing.listRecordShares(entity, record); }
  createRecordShare(body: CreateRecordShareBody): Observable<RecordShareItem> { return this.sharing.createRecordShare(body); }
  deleteRecordShare(id: string): Observable<void> { return this.sharing.deleteRecordShare(id); }
  reassignOwner(body: ReassignOwnerBody): Observable<OwnerItem> { return this.sharing.reassignOwner(body); }
  listEntityDefaultShares(entity: string): Observable<EntityDefaultShareItem[]> { return this.sdk.getAllPages(`${ROOT}/entity-default-shares`, { entity }); }
  createEntityDefaultShare(body: CreateEntityDefaultShareBody): Observable<EntityDefaultShareItem> { return this.sdk.post(`${ROOT}/entity-default-shares`, { body }); }
  deleteEntityDefaultShare(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/entity-default-shares/${id}`); }

  // Permission sets and conflict rules

  listPermissionSets(): Observable<PermissionSetItem[]> { return this.sdk.getAllPages(`${ROOT}/permission-sets`); }
  getPermissionSet(id: string): Observable<PermissionSetDetail> { return this.sdk.get(`${ROOT}/permission-sets/${id}`); }
  createPermissionSet(body: CreatePermissionSetBody): Observable<PermissionSetItem> { return this.sdk.post(`${ROOT}/permission-sets`, { body }); }
  updatePermissionSet(id: string, body: UpdatePermissionSetBody, version: number): Observable<PermissionSetItem> { return this.sdk.patch(`${ROOT}/permission-sets/${id}`, { body, ifMatch: version }); }
  deletePermissionSet(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/permission-sets/${id}`); }
  setPermissionSetEntityAccess(id: string, body: SetEntityAccessItem): Observable<SetEntityAccessItem> { return this.sdk.post(`${ROOT}/permission-sets/${id}/entity-access`, { body }); }
  addPermissionSetPrivilege(id: string, code: string): Observable<void> { return this.sdk.post(`${ROOT}/permission-sets/${id}/privileges`, { body: { privilege_key: code } }); }
  removePermissionSetPrivilege(id: string, code: string): Observable<void> { return this.sdk.delete(`${ROOT}/permission-sets/${id}/privileges/${part(code)}`); }
  listPermissionSetAssignments(id: string): Observable<PermissionSetAssignment[]> { return this.sdk.getAllPages(`${ROOT}/permission-set-assignments/${id}`); }
  assignPermissionSet(id: string, body: CreatePermissionSetAssignmentBody): Observable<PermissionSetAssignment> { return this.sdk.post(`${ROOT}/permission-set-assignments/${id}`, { body }); }
  removePermissionSetAssignment(id: string, assignment: string): Observable<void> { return this.sdk.delete(`${ROOT}/permission-set-assignments/${id}/${assignment}`); }
  listConflictRules(): Observable<ConflictRule[]> { return this.sdk.getAllPages(`${ROOT}/role-conflicts/rules`); }
  createConflictRule(body: CreateConflictRuleBody): Observable<ConflictRule> { return this.sdk.post(`${ROOT}/role-conflicts/rules`, { body }); }
  deleteConflictRule(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/role-conflicts/rules/${id}`); }
  listCurrentConflicts(): Observable<CurrentConflict[]> { return this.sdk.getAllPages(`${ROOT}/role-conflicts/current`); }

  // Signing in

  getRoleAuthPolicy(role: string): Observable<RoleAuthPolicy> { return this.sdk.get(`${ROOT}/roles/${part(role)}/auth-policy`); }
  updateRoleAuthPolicy(role: string, body: RoleAuthPolicyBody): Observable<RoleAuthPolicy> { return this.sdk.put(`${ROOT}/roles/${part(role)}/auth-policy`, { body }); }
  /** Every active account and the second steps it has, administrators first. */
  mfaCoverage({ roleId, missingOnly }: { roleId?: string; missingOnly?: boolean } = {}): Observable<MfaCoverageRow[]> {
    return this.sdk.getAllPages(`${ROOT}/mfa/coverage`, { ...(roleId ? { role_id: roleId } : {}), ...(missingOnly ? { missing_only: 'true' } : {}) });
  }
  mfaCoverageSummary(): Observable<MfaCoverageSummary[]> { return this.sdk.get(`${ROOT}/mfa/coverage/summary`); }

  listOidcProviders(): Observable<OidcProviderItem[]> { return this.sdk.getAllPages(`${ROOT}/oidc-providers`); }
  listOidcPresets(): Observable<OidcPresetItem[]> { return this.sdk.get(`${ROOT}/oidc-presets`); }
  createOidcProvider(body: CreateOidcProviderBody): Observable<OidcProviderItem> { return this.sdk.post(`${ROOT}/oidc-providers`, { body }); }
  updateOidcProvider(id: string, body: UpdateOidcProviderBody, version: number): Observable<OidcProviderItem> { return this.sdk.patch(`${ROOT}/oidc-providers/${part(id)}`, { body, ifMatch: version }); }
  deleteOidcProvider(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/oidc-providers/${part(id)}`); }
  /** Starts a sign-in to try the provider out; it goes on at `authorize_url`. */
  testOidcProvider(id: string): Observable<OidcTestStart> { return this.sdk.post(`${ROOT}/oidc-providers/${part(id)}/test`, { body: {} }); }
  oidcProviderHealth(id: string): Observable<OidcProviderHealthItem> { return this.sdk.get(`${ROOT}/oidc-providers/${part(id)}/health`); }
  listOidcDomains(): Observable<OidcDomainItem[]> { return this.sdk.getAllPages(`${ROOT}/oidc-domains`); }
  createOidcDomain(body: CreateOidcDomainBody): Observable<OidcDomainItem> { return this.sdk.post(`${ROOT}/oidc-domains`, { body }); }
  verifyOidcDomain(id: string): Observable<OidcDomainItem> { return this.sdk.post(`${ROOT}/oidc-domains/${part(id)}/verify`, { body: {} }); }
  deleteOidcDomain(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/oidc-domains/${part(id)}`); }
  listOidcGroupMappings(provider: string): Observable<OidcGroupMappingItem[]> { return this.sdk.getAllPages(`${ROOT}/oidc-providers/${part(provider)}/group-mappings`); }
  createOidcGroupMapping(provider: string, body: CreateOidcGroupMappingBody): Observable<OidcGroupMappingItem> { return this.sdk.post(`${ROOT}/oidc-providers/${part(provider)}/group-mappings`, { body }); }
  deleteOidcGroupMapping(provider: string, mapping: string): Observable<void> { return this.sdk.delete(`${ROOT}/oidc-providers/${part(provider)}/group-mappings/${part(mapping)}`); }

  // Sessions: everybody's, or those of the people with one role or of one person

  listSessions(role?: string, page = 1, size = 50): Observable<Page<AdminSessionItem>> {
    return this.sdk.get(`${ROOT}/sessions`, { query: { page: `${page}`, page_size: `${size}`, ...(role ? { role_id: role } : {}) } });
  }
  listUserSessions(user: string, page = 1, size = 50): Observable<Page<AdminSessionItem>> {
    return this.sdk.get(`${ROOT}/users/${part(user)}/sessions`, { query: { page: `${page}`, page_size: `${size}` } });
  }
  endSession(session: string): Observable<void> { return this.sdk.delete(`${ROOT}/sessions/${part(session)}`); }
  revokeUserSessions(user: string): Observable<SessionsEnded> { return this.sdk.post(`${ROOT}/users/${part(user)}/sessions/revoke-all`, { body: {} }); }
  revokeRoleSessions(role: string): Observable<SessionsEnded> { return this.sdk.post(`${ROOT}/roles/${part(role)}/sessions/revoke-all`, { body: {} }); }
}
