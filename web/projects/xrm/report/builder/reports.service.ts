import { Injectable, inject } from '@angular/core';
import { type ApiComponents, SdkService } from '@attome/base';
import { type Observable, map } from 'rxjs';
import type { AnswerGroup, Parameter, SavedReport, Spec } from './report';

/** Who a report is shared with, and what they may do with it. */
export type ReportShare = ApiComponents['schemas']['QueryShare'];
/** What is run: a report as it stands, or a saved one by its id. */
export interface RunRequest { spec?: Spec; query_id?: string; params: Spec }
/** Records, or groups with their figures. */
export interface RunAnswer { items?: Spec[]; next_cursor?: string | null; groups?: AnswerGroup[] }
/** What was saved, or that somebody has to approve it first. */
export interface Saved { id?: string; approval_pending?: boolean }

@Injectable({ providedIn: 'root' })
export class ReportsService {
  private readonly sdk = inject(SdkService);

  /** The reports this person can open. */
  all(): Observable<SavedReport[]> {
    return this.sdk.getAllPages<SavedReport & { query_spec: Spec | null }>('/api/v1/queries/shared').pipe(map(all => all.filter(one => !!one.query_spec)));
  }

  /** Runs a report with the rights of whoever looks at it. */
  run(request: RunRequest): Observable<RunAnswer> { return this.sdk.post<RunAnswer>('/api/v1/query/run', { body: request }); }

  create(name: string, query_spec: Spec, parameters: readonly Parameter[]): Observable<Saved> {
    return this.sdk.post<Saved>('/api/v1/admin/queries', { body: { name, query_spec, parameters } });
  }

  change(id: string, query_spec: Spec, parameters: readonly Parameter[]): Observable<Saved> {
    return this.sdk.patch<Saved>(`/api/v1/admin/queries/${id}/spec`, { body: { query_spec, parameters } });
  }

  shares(id: string): Observable<ReportShare[]> {
    return this.sdk.get<{ shares: ReportShare[] }>(`/api/v1/admin/query-shares/${id}`).pipe(map(({ shares }) => shares));
  }

  share(id: string, shares: readonly ReportShare[]): Observable<unknown> { return this.sdk.put(`/api/v1/admin/query-shares/${id}`, { body: { shares } }); }
}
