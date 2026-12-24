import { Injectable, inject } from '@angular/core';
import { type LocalFormat, type Page, SdkService } from '@attome/base';
import { Observable } from 'rxjs';

/** `attome_ai::agent_stats_routes::AgentPerformance`. */
export interface AgentPerformance {
  agent_id: string;
  name: string | null;
  tasks_done: number;
  tasks_resolved: number;
  tasks_measured: number;
  effectiveness_sum: number;
  handoffs: number;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  cost_unit: string | null;
  time_saved_seconds: number;
  resolution_rate: number | null;
  accuracy: number | null;
  handoff_rate: number | null;
  cost_per_task_micros: number | null;
}

/** `attome_ai::agent_stats_routes::AgentPerformanceDay`. */
export interface AgentPerformanceDay {
  day: string;
  tasks_done: number;
  tasks_resolved: number;
  tasks_measured: number;
  effectiveness_sum: number;
  handoffs: number;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  cost_unit: string | null;
  time_saved_seconds: number;
}

/** `attome_ai::agent_stats_routes::AgentRun`. */
export interface AgentRun {
  kind: 'outcome' | 'session' | string;
  id: string;
  at: string;
  session_id: string | null;
  source: string | null;
  regarding_entity: string | null;
  regarding_id: string | null;
  measured_at: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
}

/** `attome_types::CursorPage<AgentRun>`. */
export interface RunsPage {
  items: AgentRun[];
  next_cursor: string | null;
  total?: number | null;
}

export type RunsMetric = 'tasks' | 'handoffs' | 'cost';

/** `attome_ai::behaviour_routes::AgentBehaviour`. */
export interface AgentBehaviour {
  agent_id: string;
  name: string | null;
  status: string | null;
  /** `null` for a published agent object, which has no status to set. */
  row_version: number | null;
  baseline: {
    computed_at: string;
    first_activity_at: string | null;
    mean_writes_per_hour: number | null;
    stddev_writes_per_hour: number | null;
    mean_deletes_per_hour: number | null;
    stddev_deletes_per_hour: number | null;
    usual_entities: string[];
    usual_hours: number[];
  } | null;
  hours: { hour: string; writes: number; deletes: number; external_calls: number; entities: string[] }[];
  last_trip: { at: string; reason: string | null } | null;
}

/** Millionths of the price list's currency, as an amount. */
export function cost(micros: number | null, format: LocalFormat): string {
  return micros === null ? '—' : format.number(micros / 1_000_000, { maximumFractionDigits: 4 });
}

const AGENTS = '/api/v1/admin/ai/agents';

/** What agents got done, and how they behave. */
@Injectable({ providedIn: 'root' })
export class AiAgentPerformanceService {
  private readonly sdk = inject(SdkService);

  summary(from: string, to: string): Observable<Page<AgentPerformance>> {
    return this.sdk.get<Page<AgentPerformance>>(`${AGENTS}/performance`, { query: { from, to } });
  }

  daily(agentId: string, from: string, to: string): Observable<Page<AgentPerformanceDay>> {
    return this.sdk.get<Page<AgentPerformanceDay>>(`${AGENTS}/${encodeURIComponent(agentId)}/performance/daily`, { query: { from, to } });
  }

  /** The agent's status, what is usual for it, its last 24 hours and its last automatic stop. */
  behaviour(agentId: string): Observable<AgentBehaviour> {
    return this.sdk.get<AgentBehaviour>(`${AGENTS}/${encodeURIComponent(agentId)}/behaviour`);
  }

  /** A person switches a stopped agent back on: the ordinary change of its record. */
  switchOn(agentId: string, rowVersion: number | null): Observable<unknown> {
    return this.sdk.patch<unknown>(
      `/api/v1/ai_agent/${encodeURIComponent(agentId)}`,
      { body: { status: 'active' }, ifMatch: rowVersion ?? undefined },
    );
  }

  runs(agentId: string, day: string, metric: RunsMetric, cursor?: string | null): Observable<RunsPage> {
    return this.sdk.get<RunsPage>(`${AGENTS}/${encodeURIComponent(agentId)}/runs`, { query: { day, metric, ...(cursor ? { cursor } : {}) } });
  }
}
