// What lists and forms share. A list imports it from here, because the parent
// entry brings every form with it; the parent hands it on. Nothing here may
// import the parent.

export { ActionBarComponent } from './action-bar/action-bar.component';
export { ActionItemsComponent, actionLabel, appliesTo } from './action-bar/action-items.component';
export type { CatalogAction, Outcome } from './action-bar/action-items.component';
export { evaluateBusinessRuleCondition, fieldKindResolver, rulesTypesOf } from '@attome/xrm/core/entity/rules';
export type { ConditionResult, FieldKindResolver } from '@attome/xrm/core/entity/rules';
export { FIELD_LOCKED_CODES, XRM_FIELD_POLICY, computeFieldPolicies, fieldErrorsFromApiError, isEmptyFieldValue, reconcileAllowed, ruleExpressions, ruleLabel, writeWarnings } from '@attome/xrm/core/entity/rules';
export type { FieldLockEffect, FieldLockState, FieldPolicyOutcome, FieldRuleMessage, RuleWriteWarning, XrmFieldPolicy } from '@attome/xrm/core/entity/rules';
export { ConflictDialogComponent } from './conflict-dialog/conflict-dialog.component';
export type { ConflictChoice, ConflictChoices } from './conflict-dialog/conflict-dialog.component';
export { fieldValidators } from '@attome/xrm/core/entity/shared';
export { FileUploadService } from '@attome/xrm/core/entity/shared';
export type { DownloadTarget, DownloadUrlResponse, FileVersion, FileVersionPage, FinalizeResponse, RestoreVersionResponse, SessionStatusResponse, UploadSessionRequest, UploadSessionResponse } from '@attome/xrm/core/entity/shared';
export { BulkJobRunner, DEFAULT_MAX_POLLS, DEFAULT_POLL_INTERVAL_MS } from '@attome/xrm/core/entity/shared';
export type { PollOptions } from '@attome/xrm/core/entity/shared';
export { AssignButtonComponent } from './record-access/assign-button.component';
export { AssignRecordsComponent } from './record-access/assign-records.component';
export { RecordSharingService, SHARE_CAPABILITIES } from './record-access/record-sharing.service';
export type { CreateRecordShareBody, OwnerItem, ReassignOwnerBody, RecordShareItem, ShareCapability } from './record-access/record-sharing.service';
export { RecordTagsComponent } from './record-tags/record-tags.component';
export type { TagSuggestionItem } from './record-tags/record-tags.component';
export { actionAllowed } from './services/allowed-actions';
