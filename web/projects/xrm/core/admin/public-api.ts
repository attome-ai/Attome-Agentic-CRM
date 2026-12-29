// The services and their wire types now live in `@attome/xrm/core/admin/data` and are
// re-exported here so this entry point's public API is unchanged (D-314).
// Consumers outside `admin/` should import `@attome/xrm/core/admin/data` — importing
// them from here still pulls all four admin components in.
export { AdminService, XRM_FIELD_TYPES } from '@attome/xrm/core/admin/data';
export type {
  EntityMeta, EntityDetail, AttributeMeta,
  CreateEntityBody, UpdateEntityBody,
  CreateAttributeBody, UpdateAttributeBody,
  SidebarItem,
  SidebarAdminItem, SidebarPrivilege, SidebarMutation,
  XrmFieldType,
  CalendarAdminItem, CalendarMutation, CalendarTimeRange,
  CalendarHoliday,
} from '@attome/xrm/core/admin/data';
// D-789 (business rules; D-790 removed `/api/v1/admin/rules*`) — the
// `/api/v1/admin/business-rules` client and its wire types.
export { BusinessRulesService, LEGACY_RULE_KINDS } from '@attome/xrm/core/admin/data';
export type {
  BusinessRule, BusinessRuleBody, BusinessRulePatch, BusinessRuleKind, RuleAppliesTo,
  RuleRoleRef, RuleEditorWarning, RuleIssue, RuleValidateResponse, RuleTestRequest,
  RuleTestAudience, RuleTestResponse, BusinessRuleFilter, AudienceRoleOption,
} from '@attome/xrm/core/admin/data';
export { SidebarManagerComponent }    from './sidebar-manager/sidebar-manager.component';
export { SystemSettingsComponent }    from './system-settings/system-settings.component';
// Z1-T14: the secret inventory and the configuration history.
export { CachesComponent }             from './caches/caches.component';
export { ExtensionsComponent }         from './extensions/extensions.component';
// AB6-T9: capabilities and outbound breakers.
export { DependenciesComponent }       from './dependencies/dependencies.component';
export { AdminConsoleComponent } from './console/admin-console.component';
export { SecretsInventoryComponent }  from './secrets-inventory/secrets-inventory.component';
export { EntitySettingsComponent }    from './entity-settings/entity-settings.component';
export { ConfigStartsComponent }      from './config-starts/config-starts.component';
export { CalendarManagerComponent }   from './calendar-manager/calendar-manager.component';
// D-432 / M13 — the duplicate-candidate steward queue.
export { DuplicatesManagerComponent } from './duplicates-manager/duplicates-manager.component';
// D-789 section 10 — the business-rule editor (the rules admin page's route).
export { RulesManagerComponent }      from './rules-manager/rules-manager.component';
// Y14-T4: this screen's own catalogue.
export { businessRulesAr, businessRulesEn } from './rules-manager.i18n';
// Y14-T4: this screen's own catalogue.
export { duplicatesManagerAr, duplicatesManagerEn } from './duplicates-manager.i18n';
