// `@attome/xrm/dashboard` — M67 Phase 1 (`document/xrm/module/
// M67-component-platform/master-plan.md` Step 1). The Angular counterpart of the
// `attome-dashboard` crate's `declarative_widget` widget type: a renderer that
// reads a JSON-schema-driven widget config and renders it — table/list
// columns, formatting, conditional colors and links — with
// zero customer code execution (Step 2's sandboxed-component model is out of
// scope; see the crate's `declarative_widget.rs` doc comment).
export { DeclarativeWidgetRendererComponent } from './widget/declarative-widget-renderer/declarative-widget-renderer.component';
export type {
  DeclarativeWidgetConfig,
  DeclarativeWidgetColumn,
  ColumnFormat,
  ConditionalColorRule,
  Condition,
  ConditionOperator,
  LinkSpec,
} from './widget/declarative-widget-renderer/declarative-widget.types';
export {
  evaluateCondition,
  resolveConditionalColor,
  isSafeLinkTarget,
  substitutePlaceholders,
} from './widget/declarative-widget-renderer/declarative-widget.util';

// M26 Phase 2 backlog — the first dashboard-viewer slice (read-only
// rendering of a live page/section/widget tree at `/xrm/dashboard/view`, no
// chart library; see `DashboardWidgetViewComponent`'s own doc comment for
// the full scope decision).
export { DashboardViewerComponent } from './viewer/dashboard-viewer/dashboard-viewer.component';
export { DashboardSectionViewComponent } from './viewer/dashboard-section-view/dashboard-section-view.component';
export { DashboardWidgetViewComponent } from './viewer/dashboard-widget-view/dashboard-widget-view.component';
export type { ChartBucket } from './viewer/dashboard-widget-view/dashboard-widget-view.component';
// The words and the filters of a dashboard, for its designer.
export { DashboardWords, nameIn } from './viewer/words/dashboard-words';
export { type DashboardProblem, problemsOf } from './viewer/words/dashboard-problems';
export { DashboardFilterComponent } from './viewer/dashboard-viewer/dashboard-filter.component';
export { daysOf, parametersOf, startingValue } from './viewer/dashboard-viewer/filter-values';
export type { NarrowedField } from './viewer/dashboard-viewer/filter-values';
export { variableNames, widgetConfig } from './viewer/dashboard-widget-view/widget-config';

// The dashboard embed (by id or tag, in a form or the home page) is the
// entry point `@attome/xrm/dashboard/embed` (AA14-T6).

// The metrics: the catalogue, the scorecards and the values of one metric.
export { MetricCatalogueComponent } from './metrics/metric-catalogue.component';
export { MetricValuesComponent } from './metrics/metric-values.component';
export { ScorecardComponent } from './metrics/scorecard.component';
export { ScorecardsComponent } from './metrics/scorecards.component';

// M26 (Dashboard) gap-fill — the template gallery (moved from
// `@attome/xrm/report`, R-10 step 1: new-module UI belongs in the module
// that owns it, not the legacy report entry point).
export { DashboardTemplateGalleryComponent } from './gallery/dashboard-template-gallery/dashboard-template-gallery.component';

// The designer (`/xrm/dashboard/{id}/design`) is an entry point of its own,
// `@attome/xrm/dashboard/designer`, so that only its route loads it.
