// @attome/xrm/ai: the AI pages, the forms of its record types and the parts other
// apps' forms show. An entry point of its own, so nothing of it is loaded where AI is not used.
export { AiActionsService } from './services/ai-actions.service';
export type { ActionOutcome, ActionSummary, Provenance, SuggestionDecision } from './services/ai-actions.service';
export { registerAiEntityForms } from './provide-ai-entity-forms';

// Administration
export { AiStatusComponent, overall, type AiStatus } from './status/status.component';
export { AiSwitchesComponent } from './switches/switches.component';
export { AiSpendComponent, spendState, type SpendLine, type SpendReport } from './spend/spend.component';
export { AiGovernanceComponent } from './governance/governance.component';
export { AiMcpServersComponent } from './mcp-servers/mcp-servers.component';
export { AgentDesignerComponent } from './agent-designer/agent-designer.component';
export { agentDesignerAr, agentDesignerEn } from './agent-designer.i18n';
export { AiPlaygroundComponent } from './playground/ai-playground.component';
export { AiPendingActionsComponent, type DeferredAction } from './autonomy/pending-actions.component';
export { AiAgentSessionsComponent } from './admin/agent-sessions/ai-agent-sessions.component';
export { agentSessionsAr, agentSessionsEn } from './agent-sessions.i18n';
export { AgentPrincipalsComponent } from './admin/agent-principals/agent-principals.component';
export { agentPrincipalsAr, agentPrincipalsEn } from './agent-principals.i18n';
export { AiAgentPerformanceComponent } from './admin/agent-performance/ai-agent-performance.component';
export { AiAgentPerformanceService } from './admin/agent-performance/ai-agent-performance.service';
export type { AgentPerformance, AgentPerformanceDay, AgentRun, RunsMetric, RunsPage } from './admin/agent-performance/ai-agent-performance.service';
export { AiWorkShareComponent } from './admin/work-share/ai-work-share.component';
export { AiWorkShareService } from './admin/work-share/ai-work-share.service';
export type { DoneBy, ProcessShare, ShareDay, ShareEvent, ShareEventsPage } from './admin/work-share/ai-work-share.service';

// The tabs of an agent's form
export { AUTONOMY_LEVELS, AiAgentAutonomyComponent, raisesConsequential } from './autonomy/agent-autonomy.component';
export type { AutonomyEntry, AutonomyLevel, AutonomyRow } from './autonomy/agent-autonomy.component';
export { AiAgentCustomerAccessComponent, CUSTOMER_ACCESS_LEVELS, servesCustomers } from './autonomy/agent-customer-access.component';
export type { AccessPortal, CustomerAccess, CustomerAccessLevel } from './autonomy/agent-customer-access.component';
export { AiAgentTrialComponent } from './autonomy/agent-trial.component';
export type { ActionAgreement, DifferentDecision, TrialReport } from './autonomy/agent-trial.component';

// Everyday work: a person's follow-ups, an invoice's reminders and promises, a meeting's brief and notes
export { AiFollowupsComponent, type AiFollowupItem } from './followups/ai-followups.component';
export { AiCollectionsPanelComponent } from './collections/ai-collections-panel.component';
export { AiCollectionsService, awaitsReview, stillOpen } from './collections/ai-collections.service';
export type { CollectionsReminder, PaymentPromise, PromiseChanged } from './collections/ai-collections.service';
export { AiMeetingBriefComponent, textDir } from './meeting/ai-meeting-brief.component';
export { AiMeetingNotesComponent, valueText } from './meeting/ai-meeting-notes.component';
export { AiMeetingService, checkedIndexes, parseNotesItems, toMeetingNotes } from './meeting/ai-meeting.service';
export type { MeetingActionItem, MeetingBrief, MeetingNotes, MeetingNotesQueued, MeetingRecordUpdate, NotesRecord } from './meeting/ai-meeting.service';
