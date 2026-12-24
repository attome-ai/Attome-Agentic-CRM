import { Injectable, inject } from '@angular/core';
import { type ApiComponents, type Page, SdkService } from '@attome/base';
import type { QueryFilter } from '@attome/xrm/core/query/data';
import { type Observable, map } from 'rxjs';

type Schemas = ApiComponents['schemas'];
export type QualityScore = Schemas['QualityScoreView'];
export type QualityRule = Schemas['QualityRuleView'];

/** What is measured, 0 to 100: the first is made of the others. */
export const DIMENSIONS = ['overall', 'completeness', 'uniqueness', 'validity', 'consistency', 'timeliness'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
/** The parts of the overall score. */
export const PARTS = DIMENSIONS.slice(1) as readonly Dimension[];

/** Where the work on a problem stands. */
export const PROBLEM_STATES = ['open', 'in_progress', 'fixed', 'accepted', 'resolved'] as const;
export type ProblemState = (typeof PROBLEM_STATES)[number];
/** Somebody still has to do something about it. */
export const WAITING: readonly ProblemState[] = ['open', 'in_progress'];

/** What can be wrong with a record: a required field is empty, or it is there twice. */
export const PROBLEM_KINDS = ['completeness', 'uniqueness'] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

export interface QualityProblem {
  id: string;
  entity_logicalname: string;
  record_id: string;
  dimension: ProblemKind;
  /** The field it is about; empty for a record that is there twice. */
  field_logicalname: string;
  related_record_id: string | null;
  status: ProblemState;
  detected_at: string;
  due_at: string | null;
  owner_id: string | null;
  accepted_reason: string | null;
}
export interface ProblemsWanted { entity?: string | null; states?: readonly ProblemState[]; kind?: ProblemKind | null; owner?: string | null }

/** `validity`: one value makes sense; `consistency`: a record's values agree. */
export const RULE_KINDS = ['validity', 'consistency'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** What a record type without a target of its own has to reach, and how long its problems may take. */
export const STANDARD = { threshold: 70, solveDays: 7 } as const;
export interface QualityTarget {
  entity: string;
  threshold: number;
  /** A record not changed for this many days is out of date. */
  timeliness_days: number | null;
  issue_sla_days: number | null;
  record_scoring: boolean;
  /** How much each part counts; one that is not named counts once. */
  dimension_weights: Partial<Record<Dimension, number>>;
}

export const FIXES = ['trim_spaces', 'title_case', 'digits_to_western', 'phone_e164'] as const;
export type Fix = (typeof FIXES)[number];
/** The countries whose national numbers the server can read. */
export const PHONE_COUNTRIES: readonly string[] = ['SA', 'AE', 'KW', 'BH', 'OM', 'QA', 'JO', 'EG'];
/** The most records one clean-up takes. */
export const MOST_RECORDS = 500;
export interface CleanUp { entity: string; attribute: string; fix: Fix | { fix: Fix; country: string }; filters: QueryFilter[] }
export type CleanUpPreview = Schemas['BulkEditPreview'];
export type CleanUpDone = Schemas['BulkEditSubmitted'];

const BASE = '/api/v1/admin/data/quality';
const only = (entity: string | null | undefined): Record<string, string> => (entity ? { entity } : {});

/** How good the stored data is: scores, problems, rules, targets and clean-ups (docs/data-quality.md). */
@Injectable({ providedIn: 'root' })
export class DataQualityService {
  private readonly sdk = inject(SdkService);

  /** The newest score of every part, of one record type or of all. */
  scores(entity?: string | null): Observable<QualityScore[]> { return this.sdk.getAllPages<QualityScore>(`${BASE}/scores`, only(entity)); }
  /** One part's scores by day, newest first. */
  history(entity: string, dimension: Dimension, days: number): Observable<QualityScore[]> {
    return this.sdk.get<Page<QualityScore>>(`${BASE}/scores/history`, { query: { entity, dimension, page: 1, page_size: days } }).pipe(map(page => page.items));
  }

  problems({ entity, states, kind, owner }: ProblemsWanted, page: number, size: number): Observable<Page<QualityProblem>> {
    return this.sdk.get<Page<QualityProblem>>(`${BASE}/issues`, {
      query: { ...only(entity), ...(states?.length && { status: states.join(',') }), ...(kind && { dimension: kind }), ...(owner && { owner_id: owner }), page, page_size: size },
    });
  }
  /** Accepting a problem as it is needs a reason. */
  move(id: string, status: ProblemState, accepted_reason: string | null = null): Observable<void> {
    return this.sdk.patch<void>(`${BASE}/issues/${id}`, { body: { status, accepted_reason } });
  }

  rules(entity?: string | null): Observable<QualityRule[]> { return this.sdk.getAllPages<QualityRule>(`${BASE}/rules`, only(entity)); }
  createRule(body: { entity: string; attribute: string | null; dimension: RuleKind; expression: string }): Observable<QualityRule> {
    return this.sdk.post<QualityRule>(`${BASE}/rules`, { body });
  }
  updateRule({ id, row_version }: QualityRule, change: { expression?: string; enabled?: boolean }): Observable<QualityRule> {
    return this.sdk.patch<QualityRule>(`${BASE}/rules/${id}`, { body: { ...change, row_version } });
  }
  removeRule(id: string): Observable<void> { return this.sdk.delete(`${BASE}/rules/${id}`); }

  targets(entity?: string | null): Observable<QualityTarget[]> { return this.sdk.getAllPages<QualityTarget>(`${BASE}/targets`, only(entity)); }
  /** The whole target: what is left out has its standard value. */
  setTarget({ entity, ...body }: QualityTarget): Observable<QualityTarget> { return this.sdk.put<QualityTarget>(`${BASE}/targets/${encodeURIComponent(entity)}`, { body }); }
  removeTarget(entity: string): Observable<void> { return this.sdk.delete(`${BASE}/targets/${encodeURIComponent(entity)}`); }

  /** What a clean-up would change, changing nothing. */
  tryOut(body: CleanUp): Observable<CleanUpPreview> { return this.sdk.post<CleanUpPreview>(`${BASE}/fixes/preview`, { body }); }
  /** Cleans up as one bulk change, with what it takes to put it back. */
  cleanUp(body: CleanUp): Observable<CleanUpDone> { return this.sdk.post<CleanUpDone>(`${BASE}/fixes/apply`, { body }); }
}
