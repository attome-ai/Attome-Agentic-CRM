export { ApprovalsAdminService }      from './services/approvals-admin.service';
export { ApprovalQueueListComponent } from './approval/list/approval-queue-list/approval-queue-list.component';
export { ApprovalStepsComponent, type StepDraft, draftOf, missingIn, stepOf } from './policy/approval-steps.component';
export { ApproversComponent } from './policy/approvers.component';
export { ApprovalPolicyListComponent } from './policy/list/approval-policy-list/approval-policy-list.component';
export type {
  ApprovalRequestItem, ApprovalRequestsPage, DecideResponse,
  ApprovalPlan, ApprovalStep, StepMode, OnTimeout,
  ApprovalPolicy, ApprovalPoliciesPage, CreateApprovalPolicyBody, UpdateApprovalPolicyBody,
} from './services/approvals-admin.service';
// M9-T4 — one request's page and a record's approval history.
export { MyApprovalsService, DECISION_COMMENT_MAX } from './services/my-approvals.service';
export { ApprovalRequestPageComponent } from './request-page/request-page.component';
export type { ApprovalDetail, DecisionEntry } from './request-page/request-page.component';
export { ChangeTableComponent } from './changes/change-table.component';
export type { ChangedAttribute } from './changes/change-table.component';
export { ApprovalHistoryPanelComponent, APPROVAL_HISTORY_PAGE_SIZE } from './record-history/approval-history-panel.component';
export type { ApprovalHistoryItem } from './record-history/approval-history-panel.component';
// M9-T3 — the public page an emailed approval link opens.
export { ApprovalLinkPageComponent } from './email-link/approval-link-page.component';
export type { ApprovalLinkView } from './email-link/approval-link-page.component';
