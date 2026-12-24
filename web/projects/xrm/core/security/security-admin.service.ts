import { inject, Injectable } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiComponents, SdkService, Page } from '@attome/base';
import { RecordSharingService } from '@attome/xrm/core/entity';

// P-api-contract (C-26): every interface in this file used to be hand-written
// and had drifted from `crates/engine/attome-security/src/admin/*.rs`'s actual wire
// shapes (entity.service.ts's doc comment describes the same pattern this
// migration closes). Each is now `ApiComponents['schemas']['<Name>']` — the
// generated OpenAPI schema for that Rust struct — checked one at a time
// against its owning `admin/*.rs` file so a same-named-but-different schema
// never gets aliased by accident (see `RelationshipDef`'s doc comment in
// `admin.service.ts` for a real example of that trap in a sibling file).

export type PrivilegeItem = ApiComponents['schemas']['PrivilegeItem'];
// Q8-T5: an administrator's session lists and revocations.
export type AdminSessionItem = ApiComponents['schemas']['AdminSessionItem'];
export type SessionsEnded = ApiComponents['schemas']['SessionsEnded'];

// D-111: roles replace jobs as the grant-bundling concept (supersedes
// D-011/D-012). See DECISIONS.md.
export type RoleItem = ApiComponents['schemas']['RoleItem'];
export type CreateRoleBody = ApiComponents['schemas']['CreateRoleBody'];

// `position_hierarchy_enabled` deliberately excluded — it has its own
// dedicated endpoint (`updateRolePositionHierarchy` below) because toggling
// it invalidates every current holder's cached SecurityContext.
export type UpdateRoleBody = ApiComponents['schemas']['UpdateRoleBody'];

// D-369 (Assignments tab): reverse of `listUserRoles` — every user directly
// holding a role, not just the roles a given user holds.
export type RoleUserItem = ApiComponents['schemas']['RoleUserItem'];

// D-133/D-134/D-136: per-(role, entity) record-level access-level ladder —
// None(0) < Team(1) < BusinessUnit(2) < Global(3). A role holding an
// entity's privilege but no row here defaults to Global (zero-behavior-
// change guarantee) for that entity's read/write/delete depth.
export type RoleEntityAccessItem = ApiComponents['schemas']['RoleEntityAccessItem'];
export type UpsertEntityAccessGrantBody = ApiComponents['schemas']['UpsertEntityAccessGrantBody'];

// Display labels only — the underlying `value` sent to the API is unchanged
// (0=None/1=Team/2=BusinessUnit/3=Global, D-133/D-136). Relabeled per
// explicit request: value 0 as "User" (self-scoped), value 2 as
// "Organization" (was briefly "Team", which collided with value 1 — fixed).
//
// C-29 (M01 §7): `label` used to be the literal English display text. It is
// now an i18n catalog key (`security.accessLevel.*`, en.catalog.ts/
// ar.catalog.ts) — every consumer routes it through `| translate` (a
// template pipe) or `LangService.translate()` (a method that returns
// display text, e.g. `levelLabel()`) rather than rendering it directly.
export const ACCESS_LEVELS: { value: number; label: string }[] = [
  { value: 0, label: 'security.accessLevel.user' },
  { value: 1, label: 'security.accessLevel.team' },
  { value: 2, label: 'security.accessLevel.organization' },
  { value: 3, label: 'security.accessLevel.global' },
];

// Direct user -> role assignment (2026-07-27 addition, closes the D-134 gap
// noted in the security-model skill — team-mediated assignment already
// existed via add_team_role).
export type UserRoleItem = ApiComponents['schemas']['UserRoleItem'];
export type AssignUserRoleBody = ApiComponents['schemas']['AssignUserRoleBody'];
export type UserListItem = ApiComponents['schemas']['UserListItem'];

// D-133 Phase 4: teams are pure people-groupings; roles attach to a team
// ("everyone on Finance gets Finance Role") alongside direct user->role
// assignment above, not a hierarchy.
export type TeamItem = ApiComponents['schemas']['TeamItem'];
export type CreateTeamBody = ApiComponents['schemas']['CreateTeamBody'];
export type TeamMemberItem = ApiComponents['schemas']['TeamMemberItem'];
export type AddTeamMemberBody = ApiComponents['schemas']['AddTeamMemberBody'];
export type TeamRoleItem = ApiComponents['schemas']['TeamRoleItem'];

// D-133 (3): BusinessUnit-tier membership. Organization records themselves
// are managed via the generic entity route (/xrm/entity/organization/list);
// this is only the user<->org membership edge.
export type OrganizationItem = ApiComponents['schemas']['OrganizationItem'];
export type OrganizationMemberItem = ApiComponents['schemas']['OrganizationMemberItem'];
export type AddOrganizationMemberBody = ApiComponents['schemas']['AddOrganizationMemberBody'];

// D-133 (4): capability is the coarse view/action/deny axis a
// core_record_share or core_entity_default_share row grants — independent
// of the read/write/delete access-level ladder above. This one stays a
// hand-written literal union deliberately: it is a UI value list (the
// `<select>` in `record-shares.component.ts`), not a duplicate of a wire
// type — the backend's own `capability` column is an untyped `String`
// (`shares.rs`), so the generated schema for it is a bare `string` with no
// vocabulary to alias.
export type ShareCapability = 'view' | 'action' | 'deny';

export type RecordShareItem = ApiComponents['schemas']['RecordShareItem'];
export type CreateRecordShareBody = ApiComponents['schemas']['CreateRecordShareBody'];

export type ReassignOwnerBody = ApiComponents['schemas']['ReassignOwnerBody'];
export type OwnerItem = ApiComponents['schemas']['OwnerItem'];

export type EntityDefaultShareItem = ApiComponents['schemas']['EntityDefaultShareItem'];
export type CreateEntityDefaultShareBody = ApiComponents['schemas']['CreateEntityDefaultShareBody'];

// The "configured vs. effective" preview (RLS admin UI requirement): raw
// assignments (with display names attached) alongside what they actually
// resolve to, right now, uncached.
export type EffectiveAccessRoleRef = ApiComponents['schemas']['EffectiveAccessRoleRef'];
export type EffectiveAccessTeamRef = ApiComponents['schemas']['EffectiveAccessTeamRef'];
export type EffectiveAccessOrgRef = ApiComponents['schemas']['EffectiveAccessOrgRef'];
export type ConfiguredAccess = ApiComponents['schemas']['ConfiguredAccess'];
export type EffectiveAccess = ApiComponents['schemas']['EffectiveAccess'];
export type EffectiveAccessPreview = ApiComponents['schemas']['EffectiveAccessPreview'];

export type RoleGrantItem = ApiComponents['schemas']['RoleGrantItem'];
export type CreateRoleGrantBody = ApiComponents['schemas']['CreateRoleGrantBody'];

// D-369: bounded per-grant record conditions. `value` is a JSON scalar
// (string/number/boolean) for every operator except `in`, which takes a JSON
// array of scalars.
//
// C-29 (M01 §7): `label` is an i18n catalog key (`security.conditionOperator.*`)
// — see `ACCESS_LEVELS`'s comment above for the convention.
export const CONDITION_OPERATORS: { value: number; label: string }[] = [
  { value: 0, label: 'security.conditionOperator.equals' },
  { value: 1, label: 'security.conditionOperator.notEquals' },
  { value: 2, label: 'security.conditionOperator.greaterThan' },
  { value: 3, label: 'security.conditionOperator.lessThan' },
  { value: 4, label: 'security.conditionOperator.greaterThanOrEqual' },
  { value: 5, label: 'security.conditionOperator.lessThanOrEqual' },
  { value: 6, label: 'security.conditionOperator.in' },
];

export type RoleGrantConditionItem = ApiComponents['schemas']['RoleGrantConditionItem'];
export type CreateConditionBody = ApiComponents['schemas']['CreateConditionBody'];

// F013/F135 (D-111): field-security profiles — a named bundle of per-field
// read grants, assigned to roles.
export type FieldSecurityProfileItem = ApiComponents['schemas']['FieldSecurityProfileItem'];
export type CreateFieldSecurityProfileBody = ApiComponents['schemas']['CreateFieldSecurityProfileBody'];

// P-field-write-security (D-141): `can_update` is independent of `can_read`
// — a caller can hold either grant for a given (entity, field) pair without
// the other.
export type FieldSecurityProfileFieldItem = ApiComponents['schemas']['FieldSecurityProfileFieldItem'];
export type SetFieldProfileFieldBody = ApiComponents['schemas']['SetFieldProfileFieldBody'];

// Q10-T12: permission sets (Q10-T5), conflict rules (Q10-T8) and role
// templates (Q10-T7).
export type PermissionSetItem = ApiComponents['schemas']['PermissionSetItem'];
export type PermissionSetDetail = ApiComponents['schemas']['PermissionSetDetail'];
export type CreatePermissionSetBody = ApiComponents['schemas']['CreatePermissionSetBody'];
export type UpdatePermissionSetBody = ApiComponents['schemas']['UpdatePermissionSetBody'];
export type SetEntityAccessItem = ApiComponents['schemas']['SetEntityAccessItem'];
export type PermissionSetAssignment = ApiComponents['schemas']['AssignmentItem'];
export type CreatePermissionSetAssignmentBody = ApiComponents['schemas']['CreateAssignmentBody'];
export type ConflictRule = ApiComponents['schemas']['ConflictRule'];
export type CreateConflictRuleBody = ApiComponents['schemas']['CreateConflictRuleBody'];
export type CurrentConflict = ApiComponents['schemas']['CurrentConflict'];
export type RoleTemplateItem = ApiComponents['schemas']['RoleTemplateItem'];
export type InstalledRole = ApiComponents['schemas']['InstalledRole'];

// Q1-T14: sign-in providers added on screen (Q1-T4..T12).
export type OidcProviderItem = ApiComponents['schemas']['OidcProviderItem'];
export type CreateOidcProviderBody = ApiComponents['schemas']['CreateOidcProviderBody'];
export type UpdateOidcProviderBody = ApiComponents['schemas']['UpdateOidcProviderBody'];
export type OidcPresetItem = ApiComponents['schemas']['OidcPresetItem'];
export type OidcDomainItem = ApiComponents['schemas']['OidcDomainItem'];
export type CreateOidcDomainBody = ApiComponents['schemas']['CreateOidcDomainBody'];
export type OidcGroupMappingItem = ApiComponents['schemas']['OidcGroupMappingItem'];
export type CreateOidcGroupMappingBody = ApiComponents['schemas']['CreateOidcGroupMappingBody'];
export type OidcProviderHealthItem = ApiComponents['schemas']['OidcProviderHealthItem'];
export type OidcTestStart = ApiComponents['schemas']['OidcTestStart'];

// Q5-T10: a role's sign-in and second-factor policy, and MFA coverage (Q5-T9).
export type RoleAuthPolicy = ApiComponents['schemas']['RoleAuthPolicy'];
export type RoleAuthPolicyBody = ApiComponents['schemas']['RoleAuthPolicyBody'];
export type MfaCoverageRow = ApiComponents['schemas']['MfaCoverageRow'];
export type MfaCoverageSummary = ApiComponents['schemas']['MfaCoverageSummary'];

/** Q5-T10: every second factor a role may allow, strongest first. */
export const MFA_FACTORS = ['passkey', 'push', 'totp', 'recovery', 'email', 'sms', 'whatsapp'] as const;
/** Codes sent by email or message: never used for an administrator. */
export const WEAK_MFA_FACTORS: readonly string[] = ['email', 'sms', 'whatsapp'];
export const MFA_MODES = ['inherit', 'off', 'optional', 'required'] as const;

/// Q10-T12: the feature switches the advanced access screens sit behind
/// (`attome_core::feature_flag_catalog::q10_flags`), all off on a new
/// deployment so it shows only roles.
export const SECURITY_FLAGS = {
  permissionSets: 'security.permission_sets',
  roleConflicts:  'security.role_conflicts',
  grantEndDates:  'security.grant_end_dates',
  childUnits:     'security.child_units',
} as const;

/**
 * Q10-T12: a grant's create, assign, share, export and bulk levels and its
 * child-unit flags, or the table defaults for a new grant. A screen that edits
 * only read, write and delete sends these back unchanged, because an upsert
 * sets every column.
 */
export function operationLevelsOf(g?: RoleEntityAccessItem | null): Pick<
  UpsertEntityAccessGrantBody,
  | 'create_access_level' | 'assign_access_level' | 'share_access_level'
  | 'export_access_level' | 'bulk_access_level'
  | 'read_bu_children' | 'write_bu_children' | 'delete_bu_children'
  | 'assign_bu_children' | 'share_bu_children'
  | 'read_owner_subtree' | 'write_owner_subtree' | 'delete_owner_subtree'
> {
  return {
    create_access_level: g?.create_access_level ?? null,
    assign_access_level: g?.assign_access_level ?? null,
    share_access_level:  g?.share_access_level ?? null,
    export_access_level: g?.export_access_level ?? 0,
    bulk_access_level:   g?.bulk_access_level ?? 0,
    read_bu_children:    g?.read_bu_children ?? true,
    write_bu_children:   g?.write_bu_children ?? true,
    delete_bu_children:  g?.delete_bu_children ?? true,
    assign_bu_children:  g?.assign_bu_children ?? true,
    share_bu_children:   g?.share_bu_children ?? true,
    // A17-T3: no screen sets these yet; an existing grant keeps its own.
    read_owner_subtree:   g?.read_owner_subtree ?? false,
    write_owner_subtree:  g?.write_owner_subtree ?? false,
    delete_owner_subtree: g?.delete_owner_subtree ?? false,
  };
}

/**
 * A `yyyy-mm-dd` end date as the end of that day in the viewer's time zone,
 * in UTC ISO-8601; none for an empty input.
 */
export function endOfDay(day: string): string | null {
  if (!day) return null;
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
}

@Injectable({ providedIn: 'root' })
export class SecurityAdminService {
  private readonly sdk = inject(SdkService);
  // U7 Phase A: the record-share routes' one client wrapper now lives beside
  // the record form and list that also call them (`@attome/xrm/core/entity`).
  private readonly sharing = inject(RecordSharingService);

  listPrivileges(): Observable<PrivilegeItem[]> {
    return this.sdk.getAllPages<PrivilegeItem>('/api/v1/admin/security/privileges');
  }

  listRoles(): Observable<RoleItem[]> {
    return this.sdk.getAllPages<RoleItem>('/api/v1/admin/security/roles');
  }

  createRole(body: CreateRoleBody): Observable<RoleItem> {
    return this.sdk.post<RoleItem>('/api/v1/admin/security/roles', { body: body });
  }

  updateRole(id: string, body: UpdateRoleBody): Observable<RoleItem> {
    return this.sdk.patch<RoleItem>(`/api/v1/admin/security/roles/${id}`, { body: body });
  }

  /** The dedicated endpoint `updateRole` deliberately excludes — see `UpdateRoleBody`. */
  updateRolePositionHierarchy(id: string, enabled: boolean): Observable<void> {
    return this.sdk.put<void>(
      `/api/v1/admin/security/roles/${id}/position-hierarchy`,
      { body: {
      position_hierarchy_enabled: enabled,
    } },
    );
  }

  listRoleUsers(roleId: string): Observable<RoleUserItem[]> {
    return this.sdk.getAllPages<RoleUserItem>(`/api/v1/admin/security/roles/${roleId}/users`);
  }

  listRoleGrants(): Observable<RoleGrantItem[]> {
    return this.sdk.getAllPages<RoleGrantItem>('/api/v1/admin/security/role-grants');
  }

  createRoleGrant(body: CreateRoleGrantBody): Observable<RoleGrantItem> {
    return this.sdk.post<RoleGrantItem>('/api/v1/admin/security/role-grants', { body: body });
  }

  deleteRoleGrant(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/role-grants/${id}`);
  }

  // ── D-369: bounded per-grant record conditions ─────────────────────────

  listGrantConditions(grantId: string): Observable<RoleGrantConditionItem[]> {
    return this.sdk.get<RoleGrantConditionItem[]>(
      `/api/v1/admin/security/role-grants/${grantId}/conditions`,
    );
  }

  createGrantCondition(grantId: string, body: CreateConditionBody): Observable<RoleGrantConditionItem> {
    return this.sdk.post<RoleGrantConditionItem>(
      `/api/v1/admin/security/role-grants/${grantId}/conditions`,
      { body: body },
    );
  }

  deleteGrantCondition(grantId: string, conditionId: string): Observable<void> {
    return this.sdk.delete(
      `/api/v1/admin/security/role-grants/${grantId}/conditions/${conditionId}`,
    );
  }

  listFieldProfiles(): Observable<FieldSecurityProfileItem[]> {
    return this.sdk.getAllPages<FieldSecurityProfileItem>('/api/v1/admin/security/field-profiles');
  }

  createFieldProfile(body: CreateFieldSecurityProfileBody): Observable<FieldSecurityProfileItem> {
    return this.sdk.post<FieldSecurityProfileItem>('/api/v1/admin/security/field-profiles', { body: body });
  }

  listFieldProfileFields(profileId: string): Observable<FieldSecurityProfileFieldItem[]> {
    return this.sdk.getAllPages<FieldSecurityProfileFieldItem>(
      `/api/v1/admin/security/field-profiles/${profileId}/fields`,
    );
  }

  setFieldProfileField(
    profileId: string,
    body: SetFieldProfileFieldBody,
  ): Observable<FieldSecurityProfileFieldItem> {
    return this.sdk.post<FieldSecurityProfileFieldItem>(
      `/api/v1/admin/security/field-profiles/${profileId}/fields`,
      { body: body },
    );
  }

  assignFieldProfile(profileId: string, roleId: string): Observable<void> {
    return this.sdk.post<void>(
      `/api/v1/admin/security/field-profiles/${profileId}/assignments`,
      { body: { role_id: roleId } },
    );
  }

  unassignFieldProfile(profileId: string, roleId: string): Observable<void> {
    return this.sdk.delete(
      `/api/v1/admin/security/field-profiles/${profileId}/assignments/${roleId}`,
    );
  }

  // ── Role x entity access-level grants ──────────────────────────────────

  listEntityAccessGrants(): Observable<RoleEntityAccessItem[]> {
    return this.sdk.getAllPages<RoleEntityAccessItem>('/api/v1/admin/security/role-entity-access');
  }

  upsertEntityAccessGrant(body: UpsertEntityAccessGrantBody): Observable<RoleEntityAccessItem> {
    return this.sdk.post<RoleEntityAccessItem>('/api/v1/admin/security/role-entity-access', { body: body });
  }

  deleteEntityAccessGrant(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/role-entity-access/${id}`);
  }

  // ── Direct user -> role assignment ─────────────────────────────────────

  listUserRoles(userId: string): Observable<UserRoleItem[]> {
    return this.sdk.getAllPages<UserRoleItem>(`/api/v1/admin/security/users/${userId}/roles`);
  }

  assignUserRole(userId: string, body: AssignUserRoleBody): Observable<UserRoleItem> {
    return this.sdk.post<UserRoleItem>(`/api/v1/admin/security/users/${userId}/roles`, { body: body });
  }

  removeUserRole(userId: string, roleId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/users/${userId}/roles/${roleId}`);
  }

  // ── Teams: membership + team-role assignment ───────────────────────────

  listTeams(): Observable<TeamItem[]> {
    return this.sdk.getAllPages<TeamItem>('/api/v1/admin/security/teams');
  }

  createTeam(body: CreateTeamBody): Observable<TeamItem> {
    return this.sdk.post<TeamItem>('/api/v1/admin/security/teams', { body: body });
  }

  deleteTeam(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/teams/${id}`);
  }

  listTeamMembers(teamId: string): Observable<TeamMemberItem[]> {
    return this.sdk.getAllPages<TeamMemberItem>(`/api/v1/admin/security/teams/${teamId}/members`);
  }

  addTeamMember(teamId: string, body: AddTeamMemberBody): Observable<TeamMemberItem> {
    return this.sdk.post<TeamMemberItem>(`/api/v1/admin/security/teams/${teamId}/members`, { body: body });
  }

  removeTeamMember(teamId: string, userId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/teams/${teamId}/members/${userId}`);
  }

  listTeamRoles(teamId: string): Observable<TeamRoleItem[]> {
    return this.sdk.getAllPages<TeamRoleItem>(`/api/v1/admin/security/teams/${teamId}/roles`);
  }

  addTeamRole(teamId: string, roleId: string): Observable<TeamRoleItem> {
    return this.sdk.post<TeamRoleItem>(`/api/v1/admin/security/teams/${teamId}/roles`, { body: { role_id: roleId } });
  }

  removeTeamRole(teamId: string, roleId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/teams/${teamId}/roles/${roleId}`);
  }

  // ── Business units (organization membership) ───────────────────────────

  listOrganizations(): Observable<OrganizationItem[]> {
    return this.sdk.getAllPages<OrganizationItem>('/api/v1/admin/security/organizations');
  }

  listOrganizationMembers(orgId: string): Observable<OrganizationMemberItem[]> {
    return this.sdk.getAllPages<OrganizationMemberItem>(`/api/v1/admin/security/organizations/${orgId}/members`);
  }

  addOrganizationMember(orgId: string, body: AddOrganizationMemberBody): Observable<OrganizationMemberItem> {
    return this.sdk.post<OrganizationMemberItem>(`/api/v1/admin/security/organizations/${orgId}/members`, { body: body });
  }

  removeOrganizationMember(orgId: string, userId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/organizations/${orgId}/members/${userId}`);
  }

  // ── Record shares + entity-default shares (D-133 (4)) ──────────────────

  listRecordShares(entity: string, recordId: string): Observable<RecordShareItem[]> {
    return this.sharing.listRecordShares(entity, recordId);
  }

  createRecordShare(body: CreateRecordShareBody): Observable<RecordShareItem> {
    return this.sharing.createRecordShare(body);
  }

  deleteRecordShare(id: string): Observable<void> {
    return this.sharing.deleteRecordShare(id);
  }

  reassignOwner(body: ReassignOwnerBody): Observable<OwnerItem> {
    return this.sharing.reassignOwner(body);
  }

  listEntityDefaultShares(entity: string): Observable<EntityDefaultShareItem[]> {
    return this.sdk.getAllPages<EntityDefaultShareItem>('/api/v1/admin/security/entity-default-shares', { entity });
  }

  createEntityDefaultShare(body: CreateEntityDefaultShareBody): Observable<EntityDefaultShareItem> {
    return this.sdk.post<EntityDefaultShareItem>('/api/v1/admin/security/entity-default-shares', { body: body });
  }

  deleteEntityDefaultShare(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/entity-default-shares/${id}`);
  }

  // ── Permission sets (Q10-T5) ────────────────────────────────────────────

  listPermissionSets(): Observable<PermissionSetItem[]> {
    return this.sdk.getAllPages<PermissionSetItem>('/api/v1/admin/security/permission-sets');
  }

  getPermissionSet(id: string): Observable<PermissionSetDetail> {
    return this.sdk.get<PermissionSetDetail>(`/api/v1/admin/security/permission-sets/${id}`);
  }

  createPermissionSet(body: CreatePermissionSetBody): Observable<PermissionSetItem> {
    return this.sdk.post<PermissionSetItem>('/api/v1/admin/security/permission-sets', { body: body });
  }

  updatePermissionSet(id: string, body: UpdatePermissionSetBody, rowVersion: number): Observable<PermissionSetItem> {
    return this.sdk.patch<PermissionSetItem>(`/api/v1/admin/security/permission-sets/${id}`, { body: body, ifMatch: rowVersion });
  }

  deletePermissionSet(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/permission-sets/${id}`);
  }

  setPermissionSetEntityAccess(id: string, body: SetEntityAccessItem): Observable<SetEntityAccessItem> {
    return this.sdk.post<SetEntityAccessItem>(`/api/v1/admin/security/permission-sets/${id}/entity-access`, { body: body });
  }

  clearPermissionSetEntityAccess(id: string, entity: string): Observable<void> {
    return this.sdk.delete(
      `/api/v1/admin/security/permission-sets/${id}/entity-access/${encodeURIComponent(entity)}`,
    );
  }

  addPermissionSetPrivilege(id: string, privilegeKey: string): Observable<void> {
    return this.sdk.post<void>(`/api/v1/admin/security/permission-sets/${id}/privileges`, { body: { privilege_key: privilegeKey } });
  }

  removePermissionSetPrivilege(id: string, privilegeKey: string): Observable<void> {
    return this.sdk.delete(
      `/api/v1/admin/security/permission-sets/${id}/privileges/${encodeURIComponent(privilegeKey)}`,
    );
  }

  listPermissionSetAssignments(id: string): Observable<PermissionSetAssignment[]> {
    return this.sdk.getAllPages<PermissionSetAssignment>(`/api/v1/admin/security/permission-set-assignments/${id}`);
  }

  assignPermissionSet(id: string, body: CreatePermissionSetAssignmentBody): Observable<PermissionSetAssignment> {
    return this.sdk.post<PermissionSetAssignment>(`/api/v1/admin/security/permission-set-assignments/${id}`, { body: body });
  }

  removePermissionSetAssignment(id: string, assignmentId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/permission-set-assignments/${id}/${assignmentId}`);
  }

  // ── Conflict rules (Q10-T8) ─────────────────────────────────────────────

  listConflictRules(): Observable<ConflictRule[]> {
    return this.sdk.getAllPages<ConflictRule>('/api/v1/admin/security/role-conflicts/rules');
  }

  createConflictRule(body: CreateConflictRuleBody): Observable<ConflictRule> {
    return this.sdk.post<ConflictRule>('/api/v1/admin/security/role-conflicts/rules', { body: body });
  }

  deleteConflictRule(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/role-conflicts/rules/${id}`);
  }

  listCurrentConflicts(): Observable<CurrentConflict[]> {
    return this.sdk.getAllPages<CurrentConflict>('/api/v1/admin/security/role-conflicts/current');
  }

  // ── Role templates (Q10-T7) ─────────────────────────────────────────────

  listRoleTemplates(): Observable<RoleTemplateItem[]> {
    return this.sdk.get<RoleTemplateItem[]>('/api/v1/admin/security/role-templates');
  }

  installRoleTemplate(key: string, name: string | null): Observable<InstalledRole> {
    return this.sdk.post<InstalledRole>(
      `/api/v1/admin/security/role-templates/${encodeURIComponent(key)}/install`,
      { body: { name } },
    );
  }

  // ── Effective-access preview ────────────────────────────────────────────

  effectiveAccessPreview(userId: string): Observable<EffectiveAccessPreview> {
    return this.sdk.get<EffectiveAccessPreview>(`/api/v1/admin/security/users/${userId}/effective-access`);
  }

  // ── User lookup by email (shared by the pages below) ────────────────────

  /**
   * `page` is 1-indexed (D-793). Backend caps `page_size` at 200 (attome_types::MAX_PAGE_SIZE).
   * Returns the shared `Page<T>` envelope (`@attome/base`) instead of a
   * service-local `UserListPage` — C-26 (guidelines §12).
   */
  listUsers(page = 1, pageSize = 200): Observable<Page<UserListItem>> {
    return this.sdk.get<Page<UserListItem>>(
      '/api/v1/admin/security/users',
      { query: {
      page: String(page), page_size: String(pageSize),
    } },
    );
  }

  findUserByEmail(email: string): Observable<ApiComponents['schemas']['UserLookupItem'][]> {
    return this.sdk.get<ApiComponents['schemas']['UserLookupItem'][]>(
      '/api/v1/admin/security/users/lookup',
      { query: { email } },
    );
  }
  // ── Q5-T10: role sign-in policy and MFA coverage ────────────────────────

  getRoleAuthPolicy(roleId: string): Observable<RoleAuthPolicy> {
    return this.sdk.get<RoleAuthPolicy>(`/api/v1/admin/security/roles/${encodeURIComponent(roleId)}/auth-policy`);
  }

  updateRoleAuthPolicy(roleId: string, body: RoleAuthPolicyBody): Observable<RoleAuthPolicy> {
    return this.sdk.put<RoleAuthPolicy>(`/api/v1/admin/security/roles/${encodeURIComponent(roleId)}/auth-policy`, { body: body });
  }

  /** At most 500 active accounts, administrators first. */
  mfaCoverage(filter: { roleId?: string; missingOnly?: boolean } = {}): Observable<MfaCoverageRow[]> {
    const params: Record<string, string> = {};
    if (filter.roleId) params['role_id'] = filter.roleId;
    if (filter.missingOnly) params['missing_only'] = 'true';
    return this.sdk.get<Page<MfaCoverageRow>>('/api/v1/admin/security/mfa/coverage', { query: params }).pipe(map(p => p.items));
  }

  mfaCoverageSummary(): Observable<MfaCoverageSummary[]> {
    return this.sdk.get<MfaCoverageSummary[]>('/api/v1/admin/security/mfa/coverage/summary');
  }

  // ── Q1-T14: sign-in providers ────────────────────────────────────────────

  listOidcProviders(): Observable<OidcProviderItem[]> {
    return this.sdk.getAllPages<OidcProviderItem>('/api/v1/admin/security/oidc-providers');
  }

  listOidcPresets(): Observable<OidcPresetItem[]> {
    return this.sdk.get<OidcPresetItem[]>('/api/v1/admin/security/oidc-presets');
  }

  createOidcProvider(body: CreateOidcProviderBody): Observable<OidcProviderItem> {
    return this.sdk.post<OidcProviderItem>('/api/v1/admin/security/oidc-providers', { body: body });
  }

  /** `rowVersion` goes out as `If-Match`; a stale one is a 409. */
  updateOidcProvider(id: string, body: UpdateOidcProviderBody, rowVersion: number): Observable<OidcProviderItem> {
    return this.sdk.patch<OidcProviderItem>(
      `/api/v1/admin/security/oidc-providers/${encodeURIComponent(id)}`,
      { body: body, ifMatch: rowVersion },
    );
  }

  deleteOidcProvider(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/oidc-providers/${encodeURIComponent(id)}`);
  }

  /** Starts a test sign-in; open `authorize_url` to finish it at the provider. */
  testOidcProvider(id: string): Observable<OidcTestStart> {
    return this.sdk.post<OidcTestStart>(
      `/api/v1/admin/security/oidc-providers/${encodeURIComponent(id)}/test`,
      { body: {} },
    );
  }

  oidcProviderHealth(id: string): Observable<OidcProviderHealthItem> {
    return this.sdk.get<OidcProviderHealthItem>(
      `/api/v1/admin/security/oidc-providers/${encodeURIComponent(id)}/health`,
    );
  }

  listOidcDomains(): Observable<OidcDomainItem[]> {
    return this.sdk.getAllPages<OidcDomainItem>('/api/v1/admin/security/oidc-domains');
  }

  createOidcDomain(body: CreateOidcDomainBody): Observable<OidcDomainItem> {
    return this.sdk.post<OidcDomainItem>('/api/v1/admin/security/oidc-domains', { body: body });
  }

  verifyOidcDomain(id: string): Observable<OidcDomainItem> {
    return this.sdk.post<OidcDomainItem>(
      `/api/v1/admin/security/oidc-domains/${encodeURIComponent(id)}/verify`,
      { body: {} },
    );
  }

  deleteOidcDomain(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/oidc-domains/${encodeURIComponent(id)}`);
  }

  listOidcGroupMappings(providerId: string): Observable<OidcGroupMappingItem[]> {
    return this.sdk.getAllPages<OidcGroupMappingItem>(
      `/api/v1/admin/security/oidc-providers/${encodeURIComponent(providerId)}/group-mappings`,
    );
  }

  createOidcGroupMapping(providerId: string, body: CreateOidcGroupMappingBody): Observable<OidcGroupMappingItem> {
    return this.sdk.post<OidcGroupMappingItem>(
      `/api/v1/admin/security/oidc-providers/${encodeURIComponent(providerId)}/group-mappings`,
      { body: body },
    );
  }

  deleteOidcGroupMapping(providerId: string, mappingId: string): Observable<void> {
    return this.sdk.delete(
      `/api/v1/admin/security/oidc-providers/${encodeURIComponent(providerId)}/group-mappings/${encodeURIComponent(mappingId)}`,
    );
  }

  // ── Q8-T5: sessions ──────────────────────────────────────────────────────

  /** Live sessions, deployment-wide or of one role's holders. */
  listSessions(roleId?: string, page = 1, pageSize = 50): Observable<Page<AdminSessionItem>> {
    const params: Record<string, string> = { page: String(page), page_size: String(pageSize) };
    if (roleId) params['role_id'] = roleId;
    return this.sdk.get<Page<AdminSessionItem>>('/api/v1/admin/security/sessions', { query: params });
  }

  listUserSessions(userId: string, page = 1, pageSize = 50): Observable<Page<AdminSessionItem>> {
    return this.sdk.get<Page<AdminSessionItem>>(
      `/api/v1/admin/security/users/${encodeURIComponent(userId)}/sessions`,
      { query: { page: String(page), page_size: String(pageSize) } },
    );
  }

  endSession(familyId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/security/sessions/${encodeURIComponent(familyId)}`);
  }

  revokeUserSessions(userId: string): Observable<SessionsEnded> {
    return this.sdk.post<SessionsEnded>(
      `/api/v1/admin/security/users/${encodeURIComponent(userId)}/sessions/revoke-all`,
      { body: {} },
    );
  }

  revokeRoleSessions(roleId: string): Observable<SessionsEnded> {
    return this.sdk.post<SessionsEnded>(
      `/api/v1/admin/security/roles/${encodeURIComponent(roleId)}/sessions/revoke-all`,
      { body: {} },
    );
  }
}
