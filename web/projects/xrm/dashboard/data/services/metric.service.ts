import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiComponents, Page, SdkService } from '@attome/base';

type Schemas = ApiComponents['schemas'];
export type Metric = Schemas['MetricDefinitionSummary'];
/** What a metric was worth in one period. */
export type MetricValue = Schemas['SnapshotRow'];
export type MetricComment = Schemas['MetricComment'];
export type Scorecard = Schemas['ScorecardRead'];
export type ScorecardItem = Schemas['ScorecardItem'];
export type SpreadBody = Schemas['SpreadBody'];
export type SpreadResult = Schemas['SpreadResult'];

const METRICS = '/api/v1/metrics';

/** Metrics, what they were worth, and the scorecards that show them. */
@Injectable({ providedIn: 'root' })
export class MetricService {
  private readonly sdk = inject(SdkService);

  /** Every metric the caller may see. */
  all(): Observable<Metric[]> {
    return this.sdk.getAllPages<Metric>(METRICS);
  }

  /** The values recorded for a metric, the newest period first; a corrected one stands before the one it replaced. */
  values(id: string, page: number, size: number): Observable<Page<MetricValue>> {
    return this.sdk.get<Page<MetricValue>>(`${METRICS}/${id}/snapshots`, { query: { page: String(page), page_size: String(size) } });
  }

  /** Works out the present period, or records a value entered by hand; `force` replaces the value that is there. */
  compute(id: string, body: Partial<Schemas['ComputeMetricBody']> = {}): Observable<Schemas['ComputeMetricResponse']> {
    return this.sdk.post<Schemas['ComputeMetricResponse']>(`${METRICS}/${id}/compute`, { body });
  }

  /** Works out a metric and, before it, every metric it is made of. */
  computeTree(id: string): Observable<Schemas['ComputeTreeResponse']> {
    return this.sdk.post<Schemas['ComputeTreeResponse']>(`${METRICS}/${id}/compute-tree`, { body: {} });
  }

  scorecard(id: string): Observable<Scorecard> {
    return this.sdk.get<Scorecard>(`${METRICS}/scorecards/${id}`);
  }

  /** What was written about a metric in one period, newest first. */
  comments(id: string, periodStart: string): Observable<Page<MetricComment>> {
    return this.sdk.get<Page<MetricComment>>(`${METRICS}/${id}/comments`, { query: { page: '1', page_size: '5', period_start: periodStart } });
  }

  /** Sets a period's target and divides it among the members of one of the metric's fields. */
  spreadTarget(id: string, body: SpreadBody): Observable<SpreadResult> {
    return this.sdk.post<SpreadResult>(`${METRICS}/${id}/targets/spread`, { body });
  }
}
