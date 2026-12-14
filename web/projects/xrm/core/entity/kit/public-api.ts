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
export { evaluateBusinessRuleCondition, fieldKindResolver, rulesTypesOf } from './business-rules/business-rule-condition';
export type { ConditionResult, FieldKindResolver } from './business-rules/business-rule-condition';
export { FIELD_LOCKED_CODES, XRM_FIELD_POLICY, computeFieldPolicies, fieldErrorsFromApiError, isEmptyFieldValue, reconcileAllowed, ruleExpressions, ruleLabel, writeWarnings } from './business-rules/field-policy';
export type { FieldLockEffect, FieldLockState, FieldPolicyOutcome, FieldRuleMessage, RuleWriteWarning, XrmFieldPolicy } from './business-rules/field-policy';
export { ConflictDialogComponent } from './conflict-dialog/conflict-dialog.component';
export type { ConflictChoice, ConflictChoices } from './conflict-dialog/conflict-dialog.component';
export { fieldValidators } from './field/field-checks';
export { FieldInputComponent } from './field/field-input/field-input.component';
export { FileUploadService } from './field/file-upload.service';
export type { DownloadTarget, DownloadUrlResponse, FileVersion, FileVersionPage, FinalizeResponse, RestoreVersionResponse, SessionStatusResponse, UploadSessionRequest, UploadSessionResponse } from './field/file-upload.service';
export { FileVersionsComponent } from './field/file-versions/file-versions.component';
export { ImageThumbComponent } from './field/image-thumb/image-thumb.component';
export { ImageUploadComponent } from './field/image-upload/image-upload.component';
export { PolymorphicLookupComponent, recordLabel } from './field/polymorphic-lookup/polymorphic-lookup.component';
export type { PolymorphicValue } from './field/polymorphic-lookup/polymorphic-lookup.component';
export { RichTextEditorComponent } from './field/rich-text-editor/rich-text-editor.component';
export { UploadPipeline } from './field/upload-pipeline';
export type { UploadHandlers, UploadResult, UploadTarget } from './field/upload-pipeline';
export { BulkJobRunner, DEFAULT_MAX_POLLS, DEFAULT_POLL_INTERVAL_MS } from './list/bulk-job-runner.service';
export type { PollOptions } from './list/bulk-job-runner.service';
export { EntityListComponent, resolveRouteTemplate } from './list/entity-list.component';
export { RecordAccessActionsComponent } from './record-access/record-access-actions.component';
export { RecordSharingService, SHARE_CAPABILITIES } from './record-access/record-sharing.service';
export type { CreateRecordShareBody, OwnerItem, ReassignOwnerBody, RecordShareItem, ShareCapability } from './record-access/record-sharing.service';
export { BulkTagComponent } from './record-tags/bulk-tag.component';
export { RecordTagsComponent } from './record-tags/record-tags.component';
export { RecordTypePickerComponent } from './record-type-picker/record-type-picker.component';
export type { RecordTypeOption } from './record-type-picker/record-type-picker.component';
export { actionAllowed } from './services/allowed-actions';
export { RecordChangeNotifier } from './services/record-change-notifier.service';
export type { RecordChange } from './services/record-change-notifier.service';
