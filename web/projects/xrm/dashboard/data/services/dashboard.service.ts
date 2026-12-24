import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { ApiComponents, SdkService } from '@attome/base';
import { EntityRecord } from '@attome/xrm';
import { EntityRecordResponse, EntityService } from '@attome/xrm/core/entity/data';

// R-10 (M26-dashboard-remediation) — the `@attome/xrm/dashboard/data` entry
// point: services and wire types only, no components (D-314). Every raw
// `/api/v1/attome-dashboard/...` string that used to live inline in the
// components moved here, so the bespoke lifecycle/
// health-check/widget-registry routes have exactly one client-side owner.
// Response shapes come from the generated OpenAPI contract
// (`ApiComponents['schemas'][...]`, `@attome/base`) rather than hand-mirrored
// interfaces.

export type HealthCheckResponse = ApiComponents['schemas']['HealthCheckResponse'];
export type BrokenWidgetRef     = ApiComponents['schemas']['BrokenWidgetRef'];
export type TransitionResponse  = ApiComponents['schemas']['TransitionResponse'];
export type PublishResponse     = ApiComponents['schemas']['PublishResponse'];
export type CloneResponse       = ApiComponents['schemas']['CloneResponse'];
export type RestoreResponse     = ApiComponents['schemas']['RestoreResponse'];
export type ValidateConfigResponse   = ApiComponents['schemas']['ValidateConfigResponse'];
// Dashboard 10/10 Phase 1 (D-520, D-521, D-527).
export type DraftTreeResponse   = ApiComponents['schemas']['DraftTree'];
export type TreeRecord          = ApiComponents['schemas']['TreeRecord'];
export type NewPageBody         = ApiComponents['schemas']['NewPageBody'];
export type CreatedPage         = ApiComponents['schemas']['CreatedPage'];
export type RepairedRootSection = ApiComponents['schemas']['RepairedRootSection'];
export type PublishedDashboard  = ApiComponents['schemas']['PublishedDashboard'];
export type ActivateResponse    = ApiComponents['schemas']['ActivateResponse'];
// Dashboard 10/10 Phase 2 (D-522, D-523, D-525).
export type WidgetInputs        = ApiComponents['schemas']['WidgetInputs'];
export type WidgetDataResponse  = ApiComponents['schemas']['WidgetDataResponse'];
export type PageDataResponse    = ApiComponents['schemas']['PageDataResponse'];
export type PageWidgetResult    = ApiComponents['schemas']['PageWidgetResult'];
export type StructuredBucket    = ApiComponents['schemas']['StructuredBucket'];
export type StructuredData      = ApiComponents['schemas']['StructuredData'];
export type BucketKey           = ApiComponents['schemas']['BucketKey'];
export type KpiMetric           = ApiComponents['schemas']['KpiMetric'];
export type KpiPoint            = ApiComponents['schemas']['KpiPoint'];
export type RenderKind          = ApiComponents['schemas']['RenderKind'];
export type MeasureFn           = ApiComponents['schemas']['MeasureFn'];
export type DateBucket          = ApiComponents['schemas']['DateBucket'];
// Dashboard 10/10 Phase 3.
export type WidgetRecordsInputs   = ApiComponents['schemas']['WidgetRecordsInputs'];
export type WidgetRecordsResponse = ApiComponents['schemas']['WidgetRecordsResponse'];
export type WidgetExplanation     = ApiComponents['schemas']['WidgetExplanation'];
// P7-T5/T8: drill by dimension and period comparison.
export type WidgetDrillDownInputs   = ApiComponents['schemas']['WidgetDrillDownInputs'];
export type WidgetDrillDownResponse = ApiComponents['schemas']['WidgetDrillDownResponse'];
export type WidgetCompareInputs     = ApiComponents['schemas']['WidgetCompareInputs'];
export type WidgetCompareResponse   = ApiComponents['schemas']['WidgetCompareResponse'];
export type MetricLineageNode     = ApiComponents['schemas']['MetricLineageNode'];
export type GateIssue             = ApiComponents['schemas']['GateIssue'];

/** One declared `dashboard_parameter` as the executed definition carries
 * it — the filter bar is built from these, never from live rows, so a
 * published dashboard's filter bar is part of what was published (D-543). */
export interface DashboardParameter {
  id: string;
  name: string;
  name_ar: string | null;
  page_id: string | null;
  parameter_type: 'date_range' | 'choice' | 'text' | 'number' | 'entity_lookup';
  default_value: string | null;
  /** The kind of record an `entity_lookup` asks for. */
  lookup_entity: string | null;
}

export type DashboardLifecycleAction =
  | 'submit-review' | 'approve' | 'reject' | 'publish' | 'unpublish' | 'archive' | 'start-revision';

/** What a viewer of a dashboard is shown (D-521): an immutable published
 * version, a legacy dashboard marked published with no version (rendered
 * from its live tree, never pinned), or nothing. */
export type PublishedState = 'published' | 'none';

/** One `attome_dashboard`'s full page/section/widget tree — `loadTree`'s return
 * shape. `sections` spans every page (not just one), and `widgetsBySection`
 * is keyed by section id across the whole tree, so a caller that already has
 * the tree can switch the selected page with no further network round trip. */
export interface DashboardTree {
  dashboard: EntityRecordResponse;
  pages:     EntityRecord[];
  sections:  EntityRecord[];
  widgetsBySection: ReadonlyMap<string, EntityRecord[]>;
}

/** `loadPublished`'s return shape: the published snapshot already mapped into
 * the same tree shape the draft uses, plus the parameter declarations it was
 * published with. Widgets never execute client-side: each one's data comes
 * from `pageData`/`widgetData`, which resolve the definition on the server. */
export interface PublishedView {
  state:         PublishedState;
  versionId:     string | null;
  versionNumber: number | null;
  tree:          DashboardTree | null;
  parameters:    DashboardParameter[];
}

const sequenceOf = (r: EntityRecord): number => Number(r.data['sequence'] ?? 0);

function toEntityRecord(rec: { id: string; row_version: number; data: Record<string, unknown> }, entityId = ''): EntityRecord {
  return {
    id: rec.id,
    entity_id: entityId,
    data: rec.data,
    row_version: rec.row_version,
    created_at: String(rec.data['created_at'] ?? ''),
    updated_at: String(rec.data['modified_at'] ?? ''),
  };
}

function groupWidgets(widgets: EntityRecord[]): Map<string, EntityRecord[]> {
  const bySection = new Map<string, EntityRecord[]>();
  for (const w of widgets) {
    const sectionId = String(w.data['section_id'] ?? '');
    const list = bySection.get(sectionId) ?? [];
    list.push(w);
    bySection.set(sectionId, list);
  }
  for (const list of bySection.values()) list.sort((a, b) => sequenceOf(a) - sequenceOf(b));
  return bySection;
}

/** P5-T1: what a personal publish or a share did. */
export interface PersonalResponse {
  id:               string;
  lifecycle_status: string;
  visibility:       string;
  row_version:      number;
  version_id:       string | null;
}

/** `GET .../tree` -> the tree shape every dashboard screen already renders. */
export function draftTreeToDashboardTree(tree: DraftTreeResponse): DashboardTree {
  const dashboard: EntityRecordResponse = {
    id: tree.dashboard.id,
    entity_id: '',
    data: tree.dashboard.data as Record<string, unknown>,
    row_version: tree.dashboard.row_version,
  };
  const widgets = tree.widgets.map(w => toEntityRecord(w as TreeRecordShape));
  return {
    dashboard,
    pages:    tree.pages.map(p => toEntityRecord(p as TreeRecordShape)),
    sections: tree.sections.map(s => toEntityRecord(s as TreeRecordShape)),
    widgetsBySection: groupWidgets(widgets),
  };
}

interface TreeRecordShape { id: string; row_version: number; data: Record<string, unknown> }
type SnapshotNode = Record<string, unknown>;

const without = (node: SnapshotNode, keys: string[]): SnapshotNode =>
  Object.fromEntries(Object.entries(node).filter(([k]) => !keys.includes(k)));

const asNodes = (value: unknown): SnapshotNode[] =>
  Array.isArray(value) ? value.filter((v): v is SnapshotNode => !!v && typeof v === 'object') : [];

/** A published snapshot (`layout.rs::pages_snapshot` — pages with nested
 * `sections[] {breakpoints, widgets, children}`) flattened into the draft
 * tree shape. Parent/owner ids the snapshot only encodes by nesting
 * (`page_id`, `parent_section_id`, `section_id`) are written back onto each
 * record so the viewer's existing per-page filtering keeps working. */
export function snapshotToDashboardTree(dashboardId: string, snapshot: unknown): DashboardTree {
  const root = (snapshot && typeof snapshot === 'object' ? snapshot : {}) as SnapshotNode;
  const fields = without(root, ['pages', 'dependencies', 'metric_dependencies', 'parameters', 'variables']);
  const pages: EntityRecord[] = [];
  const sections: EntityRecord[] = [];
  const widgets: EntityRecord[] = [];

  const walkSections = (nodes: SnapshotNode[], pageId: string, parentId: string | null): void => {
    for (const node of nodes) {
      const sectionId = String(node['id']);
      sections.push(toEntityRecord({
        id: sectionId, row_version: 0,
        data: { ...without(node, ['widgets', 'children', 'breakpoints']), page_id: pageId, parent_section_id: parentId },
      }));
      for (const w of asNodes(node['widgets'])) {
        widgets.push(toEntityRecord({ id: String(w['id']), row_version: 0, data: { ...w, section_id: sectionId } }));
      }
      walkSections(asNodes(node['children']), pageId, sectionId);
    }
  };

  for (const page of asNodes(root['pages'])) {
    const pageId = String(page['id']);
    pages.push(toEntityRecord({
      id: pageId, row_version: 0, data: { ...without(page, ['sections']), dashboard_id: dashboardId },
    }));
    walkSections(asNodes(page['sections']), pageId, null);
  }

  return {
    dashboard: { id: dashboardId, entity_id: '', data: fields, row_version: 0 },
    pages,
    sections,
    widgetsBySection: groupWidgets(widgets),
  };
}

const PARAMETER_TYPES = new Set(['date_range', 'choice', 'text', 'number', 'entity_lookup']);

/** A filter's declaration, from a published version or from its own record. */
export function declaredParameter(id: string, row: Readonly<Record<string, unknown>>): DashboardParameter {
  const text = (name: string): string | null => typeof row[name] === 'string' ? row[name] : null;
  const type = text('parameter_type') ?? '';
  return {
    id,
    name: text('name') ?? '',
    name_ar: text('name_ar'),
    page_id: text('page_id'),
    parameter_type: (PARAMETER_TYPES.has(type) ? type : 'text') as DashboardParameter['parameter_type'],
    default_value: text('default_value'),
    lookup_entity: text('lookup_entity_logicalname'),
  };
}

/** `snapshot.parameters[]` -> the typed declarations the filter bar renders. */
export function snapshotParameters(snapshot: unknown): DashboardParameter[] {
  const rows = (snapshot && typeof snapshot === 'object')
    ? asNodes((snapshot as SnapshotNode)['parameters'])
    : [];
  return rows
    .filter(row => typeof row['id'] === 'string' && typeof row['name'] === 'string')
    .map(row => declaredParameter(String(row['id']), row));
}

/** A widget as it is being designed, for its numbers before it is saved. */
export interface WidgetPreview {
  widget_type: string;
  config: Record<string, unknown>;
  view_id?: string | null;
  query_id?: string | null;
  /** The filters it is tied to, also those that are not saved yet. */
  filters?: Pick<DashboardParameter, 'name' | 'parameter_type' | 'default_value'>[];
  /** What the filters hold. */
  parameters?: Record<string, unknown>;
  /** The page's own time zone; without one the reader's counts. */
  timezone?: string | null;
}

@Injectable({ providedIn: 'root' })
export class DashboardService {
  private readonly sdk      = inject(SdkService);
  private readonly entities = inject(EntityService);

  /** The dashboard's whole draft tree in one call (`GET .../tree`, D-520):
   * the dashboard record, every page it owns through `dashboard_id`, every
   * section and widget under them, each with its `row_version`. Editor-only —
   * the route answers 404 to a caller without record Update. Never writes. */
  loadTree(dashboardId: string): Observable<DashboardTree> {
    return this.sdk.get<DraftTreeResponse>(`/api/v1/attome-dashboard/${dashboardId}/tree`).pipe(
      map(draftTreeToDashboardTree),
    );
  }

  /** What viewers see (`GET .../published`, D-521) — record Read only. */
  loadPublished(dashboardId: string): Observable<PublishedView> {
    return this.sdk.get<PublishedDashboard>(`/api/v1/attome-dashboard/${dashboardId}/published`).pipe(
      map((res): PublishedView => {
        const state = res.state as PublishedState;
        const hasSnapshot = state !== 'none' && res.snapshot != null;
        return {
          state,
          versionId: res.version_id ?? null,
          versionNumber: res.version_number ?? null,
          tree: hasSnapshot ? snapshotToDashboardTree(dashboardId, res.snapshot) : null,
          parameters: hasSnapshot ? snapshotParameters(res.snapshot) : [],
        };
      }),
    );
  }

  /** `POST .../pages` — the page and its root grid section in one
   * transaction, owned by `dashboardId` (D-520/D-527). */
  createPage(dashboardId: string, body: NewPageBody): Observable<CreatedPage> {
    return this.sdk.post<CreatedPage>(`/api/v1/attome-dashboard/${dashboardId}/pages`, { body });
  }

  /** `POST .../pages/{pageId}/root-section` — the explicit repair for a page
   * with no section; 409 when it already has one. */
  repairRootSection(dashboardId: string, pageId: string): Observable<RepairedRootSection> {
    return this.sdk.post<RepairedRootSection>(`/api/v1/attome-dashboard/${dashboardId}/pages/${pageId}/root-section`, { body: {} });
  }

  /**
   * One of the bespoke lifecycle transitions (`attome-dashboard::lifecycle`)
   * — always a `row_version`-guarded POST, never the generic entity PATCH
   * (the transition needs the per-dashboard advisory lock and an audit
   * write). `publish`'s response carries extra D-195 four-eyes fields
   * (`approval_pending`, `approval_request_id`, `version_id`,
   * `version_number`); a caller that needs them reads the response as
   * `PublishResponse` at the call site.
   *
   * **Not `If-Match`.** These bespoke routes take `row_version` in the JSON
   * body (`crates/engine/attome-dashboard/src/lifecycle.rs::TransitionBody`).
   */
  transition(
    id: string,
    action: DashboardLifecycleAction,
    rowVersion: number,
    body: Record<string, unknown> = {},
  ): Observable<TransitionResponse> {
    return this.sdk.post<TransitionResponse>(
      `/api/v1/attome-dashboard/${id}/${action}`,
      { body: { row_version: rowVersion, ...body } },
    );
  }

  /** P5-T1: the owner publishes a personal dashboard directly (no review). */
  publishPersonal(id: string, rowVersion: number): Observable<PersonalResponse> {
    return this.sdk.post<PersonalResponse>(`/api/v1/attome-dashboard/${id}/publish-personal`, {
      body: { row_version: rowVersion },
    });
  }

  /** P5-T1: the owner shares a personal dashboard; it returns to draft for review. */
  share(id: string, visibility: 'team' | 'organization' | 'public', rowVersion: number): Observable<PersonalResponse> {
    return this.sdk.post<PersonalResponse>(`/api/v1/attome-dashboard/${id}/share`, {
      body: { row_version: rowVersion, visibility },
    });
  }

  /** `POST /api/v1/attome-dashboard/{id}/clone` — no request body; the clone is
   * owned by the caller once created (R-04). */
  clone(id: string): Observable<CloneResponse> {
    return this.sdk.post<CloneResponse>(`/api/v1/attome-dashboard/${id}/clone`, { body: {} });
  }

  /** `POST /api/v1/attome-dashboard/{id}/versions/{versionId}/restore` — writes
   * the version into the draft only (D-521); what viewers see is unchanged. */
  restoreVersion(id: string, versionId: string): Observable<RestoreResponse> {
    return this.sdk.post<RestoreResponse>(`/api/v1/attome-dashboard/${id}/versions/${versionId}/restore`, { body: {} });
  }

  /** `POST .../versions/{versionId}/activate` — makes a stored version live
   * (rollback). 202 with `approval_pending` when four-eyes gated. */
  activateVersion(id: string, versionId: string, rowVersion: number): Observable<ActivateResponse> {
    return this.sdk.post<ActivateResponse>(
      `/api/v1/attome-dashboard/${id}/versions/${versionId}/activate`,
      { body: { row_version: rowVersion } },
    );
  }

  /** `GET /api/v1/attome-dashboard/{id}/health-check` — read-only diagnostic
   * over the dashboard's widgets' `query_id` refs (`health.rs`). */
  healthCheck(id: string): Observable<HealthCheckResponse> {
    return this.sdk.get<HealthCheckResponse>(`/api/v1/attome-dashboard/${id}/health-check`);
  }

  /** `POST .../widgets/{widgetId}/data` (D-522, D-543) — one widget's data,
   * computed on the server from the published definition (or the draft when
   * `inputs.preview` is set, which needs record Update). The client sends
   * values only — parameter values, cross-filter values — never a query, a
   * view, a filter or an aggregation, so no number is ever computed here. */
  widgetData(dashboardId: string, widgetId: string, inputs: WidgetInputs = {}): Observable<WidgetDataResponse> {
    return this.sdk.post<WidgetDataResponse>(
      `/api/v1/attome-dashboard/${dashboardId}/widgets/${widgetId}/data`,
      { body: inputs },
    );
  }

  /** What a widget would show if it were saved like this; only for somebody who may change the dashboard. */
  previewWidget(dashboardId: string, widget: WidgetPreview): Observable<WidgetDataResponse> {
    return this.sdk.post<WidgetDataResponse>(`/api/v1/attome-dashboard/${dashboardId}/widgets/preview`, { body: widget });
  }

  /** `POST .../widgets/{widgetId}/records` (Phase 3.1) — the exact records
   * behind a value or bucket, from the same resolved context as the number,
   * with an exact total and a keyset cursor. 422 for a widget that is not
   * exactly drillable. */
  widgetRecords(dashboardId: string, widgetId: string, inputs: WidgetRecordsInputs): Observable<WidgetRecordsResponse> {
    return this.sdk.post<WidgetRecordsResponse>(
      `/api/v1/attome-dashboard/${dashboardId}/widgets/${widgetId}/records`,
      { body: inputs },
    );
  }

  /** P7-T5: `POST .../widgets/{widgetId}/drill-down` — the next level of
   * buckets under the ones clicked (`path`), with a breadcrumb. */
  drillDown(dashboardId: string, widgetId: string, body: WidgetDrillDownInputs): Observable<WidgetDrillDownResponse> {
    return this.sdk.post<WidgetDrillDownResponse>(
      `/api/v1/attome-dashboard/${dashboardId}/widgets/${widgetId}/drill-down`,
      { body },
    );
  }

  /** P7-T8: `POST .../widgets/{widgetId}/compare` — the records that entered,
   * left or changed between two periods. */
  compare(dashboardId: string, widgetId: string, body: WidgetCompareInputs): Observable<WidgetCompareResponse> {
    return this.sdk.post<WidgetCompareResponse>(
      `/api/v1/attome-dashboard/${dashboardId}/widgets/${widgetId}/compare`,
      { body },
    );
  }

  /** `POST .../widgets/{widgetId}/explain` (Phase 3.2) — how the number is
   * calculated: measures, filters with their origins, timezone, scope,
   * freshness; for a governed KPI its metric, target and lineage. */
  widgetExplain(dashboardId: string, widgetId: string, inputs: WidgetInputs = {}): Observable<WidgetExplanation> {
    return this.sdk.post<WidgetExplanation>(
      `/api/v1/attome-dashboard/${dashboardId}/widgets/${widgetId}/explain`,
      { body: inputs },
    );
  }

  /** `POST .../pages/{pageId}/data` — every widget on one page in a single
   * request (at most four execute at once on the server); a widget that fails
   * carries its own `error` instead of failing the page. */
  pageData(dashboardId: string, pageId: string, inputs: WidgetInputs = {}): Observable<PageDataResponse> {
    return this.sdk.post<PageDataResponse>(
      `/api/v1/attome-dashboard/${dashboardId}/pages/${pageId}/data`,
      { body: inputs },
    );
  }

  /** `POST /api/v1/attome-dashboard/widget/validate-config` — the sanctioned
   * pre-save check for a `declarative_widget`'s `config` blob
   * (`declarative_widget.rs`'s own doc comment: generic entity CRUD has no
   * per-field business-validation hook). Never rejects with a non-2xx for a
   * structurally invalid config — `valid: false` plus `errors` is the normal
   * response shape; only auth/transport failures throw. */
  validateWidgetConfig(config: unknown, widgetType?: string): Observable<ValidateConfigResponse> {
    return this.sdk.post<ValidateConfigResponse>(
      '/api/v1/attome-dashboard/widget/validate-config',
      { body: widgetType ? { config, widget_type: widgetType } : { config } },
    );
  }
}
