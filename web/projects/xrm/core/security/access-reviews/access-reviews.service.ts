import { Injectable, inject } from '@angular/core';
import { type ApiComponents, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

type Schemas = ApiComponents['schemas'];

/** One review of who holds what. */
export type AccessReviewCampaign = Schemas['AccessReviewCampaign'];
/** One access somebody holds, to keep or to take away. */
export type AccessReviewItem = Schemas['AccessReviewItem'];
export type NewAccessReview = Schemas['CreateAccessReviewBody'];
export type AccessReviewDecision = 'keep' | 'revoke';

/** What a review can go through, in the order it is offered. */
export const REVIEW_SCOPES = ['role', 'team', 'entity_share', 's2s_client', 'agent'] as const;
export type ReviewScope = (typeof REVIEW_SCOPES)[number];

const REVIEWS = '/api/v1/admin/security/access-reviews';

@Injectable({ providedIn: 'root' })
export class AccessReviewsService {
  private readonly sdk = inject(SdkService);

  listCampaigns(): Observable<AccessReviewCampaign[]> { return this.sdk.getAllPages<AccessReviewCampaign>(REVIEWS); }
  read(id: string): Observable<AccessReviewCampaign> { return this.sdk.get<AccessReviewCampaign>(`${REVIEWS}/${id}`); }
  listItems(id: string): Observable<AccessReviewItem[]> { return this.sdk.getAllPages<AccessReviewItem>(`${REVIEWS}/${id}/items`); }
  start(body: NewAccessReview): Observable<AccessReviewCampaign> { return this.sdk.post<AccessReviewCampaign>(REVIEWS, { body }); }

  decide(id: string, item: string, decision: AccessReviewDecision, reason = ''): Observable<AccessReviewItem> {
    return this.sdk.post<AccessReviewItem>(`${REVIEWS}/${id}/items/${item}/decide`, { body: { decision, reason: reason.trim() || null } });
  }
}

/** One value of a CSV file, quoted when it holds a comma, a quote or a line break. */
function cell(value: string | null | undefined): string {
  const text = value ?? '';
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A review as a CSV file for an auditor: one line for each access, with the names of the people beside their ids. */
export function evidenceCsv(review: AccessReviewCampaign, items: readonly AccessReviewItem[], nameOf: (id: string) => string = () => ''): string {
  const header = [
    'campaign', 'campaign_id', 'scope', 'due_date', 'item_id', 'subject', 'subject_user_id', 'grant_id', 'reviewer', 'reviewer_user_id',
    'decision', 'reason', 'decided_by_name', 'decided_by', 'decided_at', 'revoked_at',
  ];
  const name = (id: string | null | undefined) => (id ? nameOf(id) : '');
  const lines = items.map(item => [
    review.name, review.id, review.scope, review.due_date, item.id, name(item.subject_user_id), item.subject_user_id, item.grant_id, name(item.reviewer_user_id), item.reviewer_user_id,
    item.decision, item.decision_reason, name(item.decided_by), item.decided_by, item.decided_at, item.revoked_at,
  ].map(cell).join(','));
  return [header.join(','), ...lines].join('\r\n') + '\r\n';
}
