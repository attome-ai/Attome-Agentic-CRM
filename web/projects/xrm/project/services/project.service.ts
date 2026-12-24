import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiComponents, Page, SdkService } from '@attome/base';

type Wire = ApiComponents['schemas'];
export type ProjectSummary = Wire['ProjectSummaryResponse'];
export type WorkItemRollupRow = Wire['WorkItemRollupRow'];
export type GanttView = Wire['GanttView'];
export type CaptureBaselineResponse = Wire['CaptureBaselineResponse'];
export type ChangeRequestDecisionResponse = Wire['ChangeRequestDecisionResponse'];
export type TimesheetDecisionResponse = Wire['TimesheetDecisionResponse'];

/** Why a baseline is taken. */
export const BASELINE_REASONS = ['initial', 'change_request', 'manual'] as const;
export type BaselineReason = (typeof BASELINE_REASONS)[number];

export interface CaptureBaselineRequest {
  label: string;
  trigger: BaselineReason;
}

@Injectable({ providedIn: 'root' })
export class ProjectService {
  private readonly sdk = inject(SdkService);

  getSummary(projectId: string): Observable<ProjectSummary> {
    return this.sdk.get<ProjectSummary>(`/api/v1/project/${projectId}/summary`);
  }

  getWorkItemRollup(projectId: string): Observable<Page<WorkItemRollupRow>> {
    return this.sdk.get<Page<WorkItemRollupRow>>(`/api/v1/project/${projectId}/work-items/rollup`);
  }

  getGantt(projectId: string): Observable<GanttView> {
    return this.sdk.get<GanttView>(`/api/v1/project/${projectId}/gantt`);
  }

  /** A baseline of that name that exists already is answered as it is. */
  captureBaseline(projectId: string, req: CaptureBaselineRequest): Observable<CaptureBaselineResponse> {
    return this.sdk.post<CaptureBaselineResponse>(`/api/v1/project/${projectId}/baseline`, { body: req });
  }

  approveChangeRequest(id: string): Observable<ChangeRequestDecisionResponse> {
    return this.sdk.post<ChangeRequestDecisionResponse>(`/api/v1/project/change-request/${id}/approve`, { body: {} });
  }

  rejectChangeRequest(id: string): Observable<ChangeRequestDecisionResponse> {
    return this.sdk.post<ChangeRequestDecisionResponse>(`/api/v1/project/change-request/${id}/reject`, { body: {} });
  }

  submitTimesheet(id: string): Observable<TimesheetDecisionResponse> {
    return this.sdk.post<TimesheetDecisionResponse>(`/api/v1/project/timesheet/${id}/submit`, { body: {} });
  }

  approveTimesheet(id: string): Observable<TimesheetDecisionResponse> {
    return this.sdk.post<TimesheetDecisionResponse>(`/api/v1/project/timesheet/${id}/approve`, { body: {} });
  }

  rejectTimesheet(id: string): Observable<TimesheetDecisionResponse> {
    return this.sdk.post<TimesheetDecisionResponse>(`/api/v1/project/timesheet/${id}/reject`, { body: {} });
  }
}
