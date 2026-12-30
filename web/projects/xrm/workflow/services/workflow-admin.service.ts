import { inject, Injectable } from '@angular/core';
import { Observable, catchError, map, of, throwError } from 'rxjs';
import { ApiComponents, type ApiError, type Page, SdkService } from '@attome/base';

// ── Response types (mirror attome-workflow/src/model.rs exactly) ─────────────────

export interface DefinitionListItem {
  id:                 string;
  logicalname:        string;
  name:               string;
  is_active:          boolean;
  published_version:  number | null;
  created_at:         string;
  /** Solution 7 (D-785): the owning layer, typed from the generated `DefinitionListItem`. */
  owner_layer?: ApiComponents['schemas']['DefinitionListItem']['owner_layer'];
}

export interface VersionSummary {
  id:             string;
  version_number: number;
  status:         string;
  published_at:   string | null;
  row_version:    number;
}

export interface DefinitionDetail {
  id:          string;
  logicalname: string;
  name:        string;
  is_active:   boolean;
  row_version: number;
  created_at:  string;
  updated_at:  string;
  versions:    VersionSummary[];
  /** Solution 7 (D-785): the owning layer, typed from the generated `DefinitionDetail`. */
  owner_layer?: ApiComponents['schemas']['DefinitionDetail']['owner_layer'];
  /** D17-T1/E8: `flow`, `journey`, `nurture` or `sequence`. */
  kind?: string;
}

export interface VersionDetail {
  id:             string;
  definition_id:  string;
  version_number: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  graph:          any;
  status:         string;
  published_at:   string | null;
  row_version:    number;
  created_at:     string;
}

// ── Request bodies ─────────────────────────────────────────────────────────────

export interface CreateDefinitionBody {
  logicalname: string;
  name:        string;
}

export interface UpdateDefinitionBody {
  name?:       string;
  is_active?:  boolean;
  row_version: number;
}

export interface CreateVersionBody {
  graph?: unknown;
}

export interface UpdateVersionGraphBody {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  graph:       any;
  row_version: number;
}

/**
 * E8-T13: a step an engine registered for `module_step` nodes
 * (`GET /api/v1/workflow/step-handlers`): its key, module, whether this
 * deployment may run it, and its settings as a JSON Schema object.
 */
export interface StepHandlerInfo {
  key: string;
  module?: string | null;
  licensed: boolean;
  available: boolean;
  config_schema: unknown;
}

// ── Runs (mirrors instance_admin.rs) ─────────────────────────────────────────

/** One time a flow ran, in the list of them. */
export interface FlowRun {
  id:            string;
  definition_id: string;
  /** The flow's name. */
  flow:           string;
  version_number: number;
  status:         string;
  started_at:     string;
  completed_at:   string | null;
  /** The record the run started on. */
  entity:    string | null;
  record_id: string | null;
  /** Why it stopped, when it failed. */
  error:     string | null;
}

/** What came of one step. */
export interface FlowStepRun {
  node_id:       string;
  /** M3-T1: the loop round, 0 outside a loop. */
  round?:        number;
  status:        string;
  attempt_count: number;
  last_error:    string | null;
  started_at:    string | null;
  completed_at:  string | null;
  /** What it was given and gave back, credentials masked by the server; absent for a large pair (`payload_ref`). */
  input?:        unknown;
  output?:       unknown;
  payload_ref?:  string | null;
}

export interface FlowRunDetail extends Omit<FlowRun, 'error'> {
  definition_version_id: string;
  started_by:            string | null;
  /** What it started with. */
  context:               unknown;
  row_version:           number;
  node_runs:             FlowStepRun[];
}

export interface StartInstanceBody {
  definition_logicalname: string;
  context?: unknown;
  correlation_entity_id?: string;
}

// ── Simulate / dry-run (mirrors attome-workflow/src/model.rs's Simulate* types) ────

export interface SimulateRequestBody {
  trigger_payload?: unknown;
  /** node id -> "approved" | "rejected", for any `approval` node the run reaches. */
  approval_decisions?: Record<string, string>;
  /** M4-T1: a real record to run against, read with the caller's access. */
  read_record?: { entity: string; id: string };
}

export interface SimulateNodeTrace {
  node_id:      string;
  node_type:    string;
  /** `succeeded` | `skipped` | `waiting` | `failed`. */
  status:       string;
  taken_port:   string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  output:       any;
  would_have:   string | null;
  error:        string | null;
}

export interface SimulateResponse {
  /** `completed` | `would_wait` | `failed`. */
  status: string;
  trace:  SimulateNodeTrace[];
}

/** M4-T2: a flow's test cases on one version and the nodes they reached. */
export interface FlowCoverage {
  tests: { id: string; name: string; blocking: boolean; passed: boolean; failures: string[] }[];
  covered: string[];
  uncovered: string[];
}

@Injectable({ providedIn: 'root' })
export class WorkflowAdminService {
  private readonly sdk = inject(SdkService);

  /** One-based, like every offset list (D-347, D-793) — `getAllPages`' default. */
  listDefinitions(isActive?: boolean): Observable<DefinitionListItem[]> {
    return this.sdk.getAllPages<DefinitionListItem>(
      '/api/v1/workflow/definitions',
      isActive === undefined ? {} : { is_active: String(isActive) },
    );
  }

  createDefinition(body: CreateDefinitionBody): Observable<DefinitionDetail> {
    return this.sdk.post<DefinitionDetail>('/api/v1/workflow/definitions', { body: body });
  }

  getDefinition(id: string): Observable<DefinitionDetail> {
    return this.sdk.get<DefinitionDetail>(`/api/v1/workflow/definitions/${id}`);
  }

  updateDefinition(id: string, body: UpdateDefinitionBody): Observable<DefinitionDetail> {
    return this.sdk.patch<DefinitionDetail>(`/api/v1/workflow/definitions/${id}`, { body: body });
  }

  deleteDefinition(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/workflow/definitions/${id}`);
  }

  createVersion(definitionId: string, body: CreateVersionBody = {}): Observable<VersionDetail> {
    return this.sdk.post<VersionDetail>(`/api/v1/workflow/definitions/${definitionId}/versions`, { body: body });
  }

  /** E8-T13: the module steps engines registered, by key. */
  stepHandlers(): Observable<StepHandlerInfo[]> {
    return this.sdk.get<{ items: StepHandlerInfo[] }>('/api/v1/workflow/step-handlers')
      .pipe(map(page => page.items ?? []));
  }

  getVersion(definitionId: string, versionId: string): Observable<VersionDetail> {
    return this.sdk.get<VersionDetail>(`/api/v1/workflow/definitions/${definitionId}/versions/${versionId}`);
  }

  updateVersionGraph(definitionId: string, versionId: string, body: UpdateVersionGraphBody): Observable<VersionDetail> {
    return this.sdk.patch<VersionDetail>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}`,
      { body: body },
    );
  }

  publishVersion(definitionId: string, versionId: string): Observable<VersionDetail> {
    return this.sdk.post<VersionDetail>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}/publish`,
      { body: {} },
    );
  }

  simulateVersion(definitionId: string, versionId: string, body: SimulateRequestBody = {}): Observable<SimulateResponse> {
    return this.sdk.post<SimulateResponse>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}/simulate`,
      { body: body },
    );
  }

  /** M4-T2: the flow's saved test cases run on this version, and the nodes none reached. */
  versionCoverage(definitionId: string, versionId: string): Observable<FlowCoverage> {
    return this.sdk.get<FlowCoverage>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}/coverage`,
    );
  }

  /** The record of the journey whose way a flow is; null without one, and for somebody who may not see journeys. */
  journeyOf(logicalname: string): Observable<string | null> {
    return this.sdk.get<{ items?: { id: string }[] }>('/api/v1/marketing_journey', {
      query: { 'filter[workflow_definition_logicalname][eq]': logicalname, page_size: '1', select: 'id' },
    }).pipe(
      map(page => page.items?.[0]?.id ?? null),
      catchError((error: ApiError) => (error.kind === 'forbidden' || error.kind === 'not_found' ? of(null) : throwError(() => error))),
    );
  }

  runs({ flow, state, page, pageSize }: { flow: string | null; state: string | null; page: number; pageSize: number }): Observable<Page<FlowRun>> {
    return this.sdk.get<Page<FlowRun>>('/api/v1/workflow/instances', {
      query: { page: String(page), page_size: String(pageSize), ...(flow ? { definition_id: flow } : {}), ...(state ? { status: state } : {}) },
    });
  }

  run(id: string): Observable<FlowRunDetail> {
    return this.sdk.get<FlowRunDetail>(`/api/v1/workflow/instances/${id}`);
  }

  /** Runs a failed one again from where it stopped, holds it, lets it go on or ends it. */
  control(id: string, what: 'retry' | 'pause' | 'resume' | 'cancel', rowVersion: number): Observable<unknown> {
    return this.sdk.post(`/api/v1/workflow/instances/${id}/${what}`, { body: { row_version: rowVersion } });
  }

  /** M4-T2: a customer test from a failed run on a record (it expects the flow to complete). */
  testFromRun(id: string): Observable<{ id: string; name: string }> {
    return this.sdk.post<{ id: string; name: string }>(`/api/v1/workflow/instances/${id}/test`, { body: {} });
  }

  startInstance(body: StartInstanceBody): Observable<{ id: string }> {
    return this.sdk.post<{ id: string }>('/api/v1/workflow/instances', { body: body });
  }
}
