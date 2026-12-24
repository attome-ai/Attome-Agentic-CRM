import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { SdkService } from '@attome/base';

/** A recommendation on an approval request (Z10-T11). */
export interface ApprovalRecommendation {
  id: string;
  request_id: string;
  recommended: 'approve' | 'reject';
  reasons: string;
  recommended_by: string;
  /** Set when an agent wrote it. */
  agent_session: string | null;
  created_at: string;
}

/** The longest decision comment the decide route accepts, in characters
 *  (`attome_approval::MAX_DECISION_COMMENT_CHARS`). */
export const DECISION_COMMENT_MAX = 2000;

/** What the person who asked can do with their own request, and what others recommend. */
@Injectable({ providedIn: 'root' })
export class MyApprovalsService {
  private readonly sdk = inject(SdkService);

  /** Z10-T10: the requester takes a pending request back to change it. */
  recall(id: string, rowVersion: number): Observable<unknown> {
    return this.sdk.post<unknown>(
      `/api/v1/approvals/${encodeURIComponent(id)}/recall`,
      { body: {} },
      { ifMatch: rowVersion },
    );
  }

  /** Z10-T10: the corrected request after a recall. */
  resubmit(id: string, payload: unknown): Observable<{ id: string }> {
    return this.sdk.post<{ id: string }>(
      `/api/v1/approvals/${encodeURIComponent(id)}/resubmit`,
      { body: { payload } },
    );
  }

  /** Z10-T11: what approvers and their agents recommend, oldest first. */
  recommendations(id: string): Observable<{ items: ApprovalRecommendation[] }> {
    return this.sdk.get<{ items: ApprovalRecommendation[] }>(
      `/api/v1/approvals/${encodeURIComponent(id)}/recommendations`,
    );
  }
}
