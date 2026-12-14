// The record list and the widgets it shares with forms (AA14-T6).
//
// D-314: an entry point compiles to one flat module and esbuild keeps every
// Angular component a barrel re-exports, so the record list importing
// EntityListComponent from `@attome/xrm/core/entity` carried the whole record
// form with it (notes, document folder, base form, team roles: 713k of the
// list's 1.3 MB). This entry holds the list and exactly what it imports; the
// parent entry re-exports all of it, so form code keeps importing from
// `@attome/xrm/core/entity`. Code in this entry imports only from itself and
// from entries that do not import the parent.

export { ActionBarComponent, actionLabel, appliesTo } from './action-bar/action-bar.component';
export type { CatalogAction } from './action-bar/action-bar.component';
export { evaluateBusinessRuleCondition, fieldKindResolver, rulesTypesOf } from '@attome/xrm/core/entity/rules';
export type { ConditionResult, FieldKindResolver } from '@attome/xrm/core/entity/rules';
export { FIELD_LOCKED_CODES, XRM_FIELD_POLICY, computeFieldPolicies, fieldErrorsFromApiError, isEmptyFieldValue, reconcileAllowed, ruleExpressions, ruleLabel, writeWarnings } from '@attome/xrm/core/entity/rules';
export type { FieldLockEffect, FieldLockState, FieldPolicyOutcome, FieldRuleMessage, RuleWriteWarning, XrmFieldPolicy } from '@attome/xrm/core/entity/rules';
export { ConflictDialogComponent } from './conflict-dialog/conflict-dialog.component';
export type { ConflictChoice, ConflictChoices } from './conflict-dialog/conflict-dialog.component';
export { fieldValidators } from '@attome/xrm/core/entity/shared';
export { FileUploadService } from '@attome/xrm/core/entity/shared';
export type { DownloadTarget, DownloadUrlResponse, FileVersion, FileVersionPage, FinalizeResponse, RestoreVersionResponse, SessionStatusResponse, UploadSessionRequest, UploadSessionResponse } from '@attome/xrm/core/entity/shared';
export { ImageThumbComponent } from './field/image-thumb/image-thumb.component';
export { BulkJobRunner, DEFAULT_MAX_POLLS, DEFAULT_POLL_INTERVAL_MS } from '@attome/xrm/core/entity/shared';
export type { PollOptions } from '@attome/xrm/core/entity/shared';
export { EntityListComponent, resolveRouteTemplate } from './list/entity-list.component';
export { RecordAccessActionsComponent } from './record-access/record-access-actions.component';
export { RecordSharingService, SHARE_CAPABILITIES } from './record-access/record-sharing.service';
export type { CreateRecordShareBody, OwnerItem, ReassignOwnerBody, RecordShareItem, ShareCapability } from './record-access/record-sharing.service';
export { BulkTagComponent } from './record-tags/bulk-tag.component';
export { RecordTagsComponent } from './record-tags/record-tags.component';
export { RecordTypePickerComponent } from './record-type-picker/record-type-picker.component';
export type { RecordTypeOption } from './record-type-picker/record-type-picker.component';
export { actionAllowed } from './services/allowed-actions';
