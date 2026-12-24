import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { SdkService, type Page } from '@attome/base';

/** A pack of actions (`ai_capability_pack`). `action_ids` is a text that holds a JSON array: read it with `parseJsonIdArray`. */
export interface CapabilityPackRow {
  id: string;
  name: string | null;
  action_ids: string | null;
}

/** A knowledge source (`knowledge_data_source`). */
export interface KnowledgeSourceRow {
  id: string;
  name: string | null;
}

/** A pack a session started with: its id and the version it had then. */
export interface AgentSessionPackRef {
  id: string;
  row_version: number;
}

export type AgentSessionStatus = 'active' | 'paused' | 'revoked' | 'ended';

/** What the list is narrowed to. */
export type AgentSessionStatusFilter = AgentSessionStatus | 'all';

/**
 * One session of an agent (`GET /api/v1/admin/agents/sessions`), with what it
 * was allowed when it started, not what its policy says now.
 *
 * `allowed_action_ids`: `null` = not narrowed by a list (what it may do at most
 * still counts), `[]` = nothing at all. Never turn one into the other.
 */
export interface AgentSessionSummary {
  id: string;
  owner_user_id: string;
  /** How far it may go at most: `read`, `reversible` or `consequential`. */
  risk_ceiling: string;
  allowed_action_ids: string[] | null;
  /** Where part of that list came from. It allows nothing by itself. */
  capability_pack_refs: AgentSessionPackRef[] | null;
  surface: string;
  agent_definition_ref: string | null;
  started_at: string;
  status: AgentSessionStatus;
  tainted: boolean;
  /** How it looks things up (`tool_invoked`, `pre_retrieved`), fixed when it started. */
  retrieval_mode: string;
  /** How its agent is set now, which counts from the next session on; `unrecognised` = a value no session starts with. */
  agent_retrieval_mode?: string | null;
}

interface QueryExecuteResponse {
  data?: { records?: Record<string, unknown>[] };
}

function text(value: unknown): string | null { return value === null || value === undefined ? null : String(value); }

/**
 * A list of ids kept as a JSON text (`capability_pack_refs`,
 * `knowledge_source_refs`, a pack's `action_ids`), or as a real list
 * (`allowed_action_ids`).
 *
 * `null` means there is no list, and is never turned into `[]` ("nothing"): only
 * the caller knows which of the two its field means.
 */
export function parseJsonIdArray(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== 'string') return null;

  const text = raw.trim();
  // An empty text field was never filled in: no list, rather than an empty one.
  if (text === '' || text === 'null') return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

/**
 * What the AI pages and forms read about agents, and the undo of what one did.
 * Pausing, resuming and ending a session are actions like any other
 * (`agent.pause`, `agent.resume`, `agent.kill`): `AiActionsService.invoke`.
 */
@Injectable({ providedIn: 'root' })
export class AdminAiService {
  private readonly sdk = inject(SdkService);

  /** The packs there are (the first 200), for the policy form. */
  listCapabilityPacks(): Observable<CapabilityPackRow[]> {
    return this.records('ai_capability_pack').pipe(map(rows => rows.map(row => ({ id: String(row['id']), name: text(row['name']), action_ids: text(row['action_ids']) }))));
  }

  /** The knowledge sources there are (the first 200), for the policy form. */
  listKnowledgeSources(): Observable<KnowledgeSourceRow[]> {
    return this.records('knowledge_data_source').pipe(map(rows => rows.map(row => ({ id: String(row['id']), name: text(row['name']) }))));
  }

  private records(entity: string): Observable<Record<string, unknown>[]> {
    return this.sdk.post<QueryExecuteResponse>('/api/v1/query/execute', { body: { entity, page_size: 200 } }).pipe(map(answer => answer.data?.records ?? []));
  }

  /** One page of sessions, the newest first. */
  listAgentSessions(
    status: AgentSessionStatusFilter,
    page: number,
    pageSize: number,
  ): Observable<Page<AgentSessionSummary>> {
    const params: Record<string, string> = {
      page: String(page),
      page_size: String(pageSize),
    };
    if (status !== 'all') params['status'] = status;
    return this.sdk.get<Page<AgentSessionSummary>>('/api/v1/admin/agents/sessions', { query: params });
  }

  /** A session's steps, oldest first (`GET /api/v1/admin/agents/sessions/{id}/trace`). */
  sessionTrace(id: string): Observable<Page<AgentTraceStep>> {
    return this.sdk.get<Page<AgentTraceStep>>(`/api/v1/admin/agents/sessions/${encodeURIComponent(id)}/trace`);
  }

  /** The sessions a supervising session delegated to. */
  sessionChildren(id: string): Observable<Page<AgentChildSession>> {
    return this.sdk.get<Page<AgentChildSession>>(`/api/v1/admin/agents/sessions/${encodeURIComponent(id)}/children`);
  }

  /** What undoing a session would do; nothing is written. */
  undoPreview(sessionId: string): Observable<Page<UndoStep>> {
    return this.sdk.get<Page<UndoStep>>(`/api/v1/ai/agent-sessions/${encodeURIComponent(sessionId)}/undo-preview`);
  }

  /** Starts the undo; the run is applied in the background. */
  startUndo(sessionId: string): Observable<{ undo_run_id: string }> {
    return this.sdk.post<{ undo_run_id: string }>(
      `/api/v1/ai/agent-sessions/${encodeURIComponent(sessionId)}/undo`,
      { body: {} },
    );
  }

  /** What rolling an agent back to `since` (ISO-8601) would do. */
  rollbackPreview(agentId: string, since: string): Observable<RollbackPreview> {
    return this.sdk.get<RollbackPreview>(
      `/api/v1/admin/ai/agents/${encodeURIComponent(agentId)}/rollback-preview`,
      { query: { since } },
    );
  }

  /** Ends the agent's sessions and undoes what it did since `since`. */
  rollback(agentId: string, since: string): Observable<{ undo_run_id: string }> {
    return this.sdk.post<{ undo_run_id: string }>(
      `/api/v1/admin/ai/agents/${encodeURIComponent(agentId)}/rollback`,
      { body: { since } },
    );
  }

  /** An undo run's status, counts and first items. */
  undoRun(runId: string): Observable<UndoRun> {
    return this.sdk.get<UndoRun>(
      `/api/v1/ai/undo-runs/${encodeURIComponent(runId)}`,
      { query: {
      page: '1', page_size: '200',
    } },
    );
  }
}

/** An agent's sessions since a time and the steps undoing them. */
export interface RollbackPreview {
  session_ids: string[];
  steps: Page<UndoStep>;
}

/** One planned undo step (`attome_ai::undo::UndoStep`). */
export interface UndoStep {
  step: 'revert_fields' | 'soft_delete' | 'restore' | 'skip' | 'not_undoable';
  entity?: string | null;
  record_id?: string | null;
  set?: Record<string, unknown>;
  reason?: string;
  changed_attributes?: string[];
  action_id?: string | null;
}

/** One item of an undo run (`undo_routes::UndoItemView`). */
export interface UndoItem {
  seq: number;
  entity: string;
  record_id: string;
  operation: string;
  outcome: 'pending' | 'restored' | 'skipped_changed' | 'not_undoable' | 'failed';
  changed_attributes: string[];
  detail: string | null;
}

/** An undo run (`undo_routes::UndoRunView`). */
export interface UndoRun {
  id: string;
  status: 'planned' | 'running' | 'done' | 'failed';
  created_at: string;
  finished_at: string | null;
  summary: Record<string, number> | null;
  items: Page<UndoItem>;
}

/** One delegated session (`session_admin::ChildSession`). */
export interface AgentChildSession {
  id:               string;
  agent_object_ref: string | null;
  surface:          string;
  started_at:       string;
  revoked_at:       string | null;
}

/** One step of a session's run (`session_admin::TraceStep`). */
export interface AgentTraceStep {
  id:             string;
  action_id:      string;
  outcome:        string;
  tool_call_id:   string | null;
  acting_user_id: string;
  created_at:     string;
}
