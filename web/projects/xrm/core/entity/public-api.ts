// @attome/xrm/core/entity: what a record form is built from. The form drawn
// from metadata alone, and the pages of the open entity routes, are
// `@attome/xrm/core/entity/dispatcher`; the lists `…/list` and `…/views`;
// the panels of the record tabs `…/tabs`, each fetched when it is opened.

// ── The base of every form ───────────────────────────────────────────────────
export { EngineFormBase, SAVED_CONFIRMATION_MS } from './base/xrm-form.base';
export type { XrmFormTabDef } from './base/xrm-form.base';
export { XrmBaseFormComponent }       from './base/base-form/xrm-base-form.component';
export { XrmTabDirective }            from './base/base-form/xrm-tab.directive';
export { XrmAsideDirective }          from './base/base-form/xrm-aside.directive';
export { RecordFactsComponent }       from './base/base-form/record-facts.component';
export { FormSectionComponent }       from './base/base-form/form-section.component';
export { recordTabDefs, RECORD_TAB_IDS, withGoldenTab } from '@attome/xrm/core/entity/data';
export type { RecordTabId }           from '@attome/xrm/core/entity/data';
export { RecordTabPanelsComponent }   from './record-tabs/record-tab-panels.component';

// ── Parts of a record's page ─────────────────────────────────────────────────
export { ActionBarComponent, appliesTo, actionLabel } from '@attome/xrm/core/entity/kit';
export type { CatalogAction, Outcome } from '@attome/xrm/core/entity/kit';
export { AssignButtonComponent, ConflictDialogComponent } from '@attome/xrm/core/entity/kit';
export type { ConflictChoice, ConflictChoices } from '@attome/xrm/core/entity/kit';
export { FollowButtonComponent, FOLLOW_ENTITY } from './follow-button/follow-button.component';
export { FollowingListComponent }     from './follow-button/following-list.component';
export { RemindMeComponent, REMINDER_ENTITY } from './reminders/remind-me.component';
export { RecordCodeComponent, recordLink } from './record-code/record-code.component';
export { PendingTimersComponent, PendingTimersPageComponent } from './pending-timers/pending-timers.component';
export type { PendingTimer }          from './pending-timers/pending-timers.component';
export { RecordChangedBannerComponent } from './record-changed-banner/record-changed-banner.component';
export type { ServerChange }          from './record-changed-banner/record-changed-banner.component';
export { PredictionBannerComponent }  from './prediction-banner/prediction-banner.component';

// ── Fields ───────────────────────────────────────────────────────────────────
export {
  AttachmentComponent, FieldInputComponent, FieldValueComponent, FileVersionsComponent, ImageUploadComponent, RichTextEditorComponent,
  UploadPipeline,
} from '@attome/xrm/core/entity/fields';
export { RecordChangeNotifier }       from '@attome/xrm/core/entity/data';
export type { UploadTarget, UploadHandlers, UploadResult } from '@attome/xrm/core/entity/fields';
export { MultiLookupComponent, linksChanged } from './field/multi-lookup/multi-lookup.component';
export { FileUploadService }          from '@attome/xrm/core/entity/kit';
export type {
  UploadSessionRequest, UploadSessionResponse, FinalizeResponse,
  SessionStatusResponse, DownloadUrlResponse,
  FileVersion, FileVersionPage, RestoreVersionResponse, DownloadTarget,
} from '@attome/xrm/core/entity/kit';

// ── Business rules in the form: a hint while typing, the server decides ──────
export {
  XRM_FIELD_POLICY, computeFieldPolicies, evaluateBusinessRuleCondition, fieldErrorsFromApiError, fieldKindResolver, FIELD_LOCKED_CODES,
  ruleExpressions, ruleLabel, rulesTypesOf, writeWarnings,
} from '@attome/xrm/core/entity/kit';
export type {
  ConditionResult, FieldKindResolver, FieldLockEffect, FieldLockState, FieldPolicyOutcome, FieldRuleMessage, RuleWriteWarning, XrmFieldPolicy,
} from '@attome/xrm/core/entity/kit';
export { XrmFieldVisibleDirective }   from './business-rules/field-visible.directive';

// ── Pages ────────────────────────────────────────────────────────────────────
export { RecycleBinComponent }        from './recycle-bin/recycle-bin.component';
export { ShareTargetComponent }       from './share-target/share-target.component';
export { TagPageComponent }           from './record-tags/tag-page.component';

// ── Records and their addresses ──────────────────────────────────────────────
export {
  EntityRouteRegistry, EntityService, duplicateWarningsOf,
  entityFormRoute, entityListRoute, entityMatchesUrlPath, logicalToUrlPath, resolveEntityUrlPath, urlPathCandidates, urlPathToLogical,
} from '@attome/xrm/core/entity/data';
export type {
  AvailableTransition, DuplicateNotice, EntityRecordResponse, EntityRouteOverride, EntityUrlResolution, ListCellRenderers,
  PaginatedAvailableTransitions, SelectionAction, TransitionRequestBody, TransitionResult,
} from '@attome/xrm/core/entity/data';
export { RecordSharingService, SHARE_CAPABILITIES } from '@attome/xrm/core/entity/kit';
export type {
  CreateRecordShareBody, OwnerItem, ReassignOwnerBody, RecordShareItem, ShareCapability,
} from '@attome/xrm/core/entity/kit';
export { BulkJobRunner, DEFAULT_MAX_POLLS, DEFAULT_POLL_INTERVAL_MS } from '@attome/xrm/core/entity/kit';
export type { PollOptions }           from '@attome/xrm/core/entity/kit';
export { provideAttomeXrm }           from './services/provide';
