// `@attome/xrm/dashboard/data` — services and wire types only, no components
// (D-314). The one owner here of every `attome-dashboard` route the web uses:
// what is done with a dashboard, what its widgets show, and the reads of its
// draft and of what is published.
export {
  DashboardService, declaredParameter, draftTreeToDashboardTree, snapshotToDashboardTree, snapshotParameters,
} from './services/dashboard.service';
export type {
  DashboardTree, PublishedView, PublishedState, DashboardLifecycleAction,
  HealthCheckResponse, BrokenWidgetRef,
  TransitionResponse, PublishResponse, CloneResponse, RestoreResponse,
  PersonalResponse,
  DraftTreeResponse, TreeRecord, NewPageBody, CreatedPage, RepairedRootSection,
  PublishedDashboard, ActivateResponse,
  DashboardParameter, WidgetInputs, WidgetDataResponse, PageDataResponse, PageWidgetResult,
  StructuredBucket, StructuredData, BucketKey, KpiMetric, KpiPoint, RenderKind, MeasureFn, DateBucket,
  WidgetRecordsInputs, WidgetRecordsResponse, WidgetExplanation, MetricLineageNode, GateIssue,
  WidgetDrillDownInputs, WidgetDrillDownResponse, WidgetCompareInputs, WidgetCompareResponse, WidgetPreview,
} from './services/dashboard.service';
export { MetricService } from './services/metric.service';
export type { Metric, MetricComment, MetricValue, Scorecard, ScorecardItem, SpreadBody, SpreadResult } from './services/metric.service';

// M26 (Dashboard) gap-fill — cross-filtering (widget A's click sets a
// dashboard variable; other widgets bound to it re-query). Moved from
// `@attome/xrm/report` (R-10 step 1) — the backend contributes only
// `dashboard_widget.emits`/`.listens` metadata, this is the whole
// client-side bus.
export {
  DashboardVariableBusService, resolveReQueryChain, widgetsListeningOn, MAX_PROPAGATION_HOPS,
} from './services/dashboard-variable-bus.service';
export type {
  WidgetCrossFilterBinding, VariableChangeEvent, VariableChoice, ReQueryNotification,
} from './services/dashboard-variable-bus.service';
