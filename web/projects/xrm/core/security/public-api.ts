// The administration of access: users, roles and what they allow, permission
// sets, protected fields, shares, sign-in providers, sessions and access
// reviews. What a person sees about their own access lives in
// `@attome/xrm/access`; the forms of a user account and a team in
// `./registration`, a lighter entry point, so that registering them does not
// pull these pages into an early chunk.
export { SecurityAdminService, MFA_FACTORS, MFA_MODES, SECURITY_FLAGS, WEAK_MFA_FACTORS } from './security-admin.service';
export type {
  AdminSessionItem, AssignUserRoleBody, ConflictRule, CreateConflictRuleBody, CurrentConflict, EffectiveAccessPreview,
  EntityDefaultShareItem, FieldSecurityProfileFieldItem, FieldSecurityProfileItem, InstalledRole, MfaCoverageRow, MfaCoverageSummary,
  OidcProviderItem, PermissionSetAssignment, PermissionSetDetail, PermissionSetItem, PrivilegeItem, RecordShareItem,
  RoleAuthPolicy, RoleAuthPolicyBody, RoleEntityAccessItem, RoleGrantConditionItem, RoleGrantItem, RoleItem, RoleTemplateItem, RoleUserItem,
  SessionsEnded, SetEntityAccessItem, ShareCapability, UpsertEntityAccessGrantBody, UserListItem, UserRoleItem,
} from './security-admin.service';

// Shared by the pages here and in `./access-admin`.
export { SwitchedOffComponent } from './switched-off.component';
export { NO_RIGHTS, type Levels, type Reach, type Rights, openLevels, reachOf } from './rights/levels';
export { ReachComponent } from './rights/reach.component';
export { RecordRightsComponent } from './rights/record-rights.component';
export { OtherRightsComponent } from './rights/other-rights.component';
export { TemplateRightsComponent } from './rights/template-rights.component';
export type { RightsChange } from './rights/type-rights.component';

// The pages
export { AccessLevelsComponent } from './access-levels.component';
export { AccessReviewsComponent } from './access-reviews/access-reviews.component';
export { FieldSecurityProfilesComponent } from './field-profiles/field-profiles.component';
export { MfaCoverageComponent } from './mfa-coverage.component';
export { OidcProviderFormComponent } from './sign-in/provider.component';
export { OidcProvidersComponent } from './sign-in/providers.component';
export { RecordSharesComponent } from './shares/record-shares.component';
export { RoleFormComponent } from './role/role-form.component';
export { SessionsAdminComponent } from './sessions-admin.component';
export { UserAccessComponent } from './user/user-access.component';
export { UsersListComponent } from './users-list.component';

// A person's own passkeys.
export { PasskeysComponent, PASSKEY_MANAGE, type MyPasskey } from './passkeys/passkeys.component';
