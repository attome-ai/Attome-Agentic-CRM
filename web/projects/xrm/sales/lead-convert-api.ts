import { inject, Injectable } from '@angular/core';
import { ApiComponents, SdkService } from '@attome/base';
import { map, Observable } from 'rxjs';

export type LeadConvertBody = ApiComponents['schemas']['LeadConvertBody'];
export type LeadConverted = ApiComponents['schemas']['LeadConverted'];
export type LeadConversionUndone = ApiComponents['schemas']['LeadConversionUndone'];
export type DuplicateMatch = ApiComponents['schemas']['DuplicateMatch'];

/** `LeadConvertPreview`, its three value maps typed as the free-form objects they are. */
export interface LeadConvertPreview {
  lead_id: string;
  account: Record<string, unknown>;
  contact: Record<string, unknown>;
  opportunity: Record<string, unknown>;
  account_matches: DuplicateMatch[];
  contact_matches: DuplicateMatch[];
  hidden_matches: number;
  /** The conversion this person can still undo. */
  undoable: string | null;
}

/** What a lead can turn into, in the order the records are made. */
export type LeadTarget = 'account' | 'contact' | 'opportunity';

/** The lead's state and version, read before a conversion or a disqualification. */
export interface LeadHead {
  id: string;
  row_version: number;
  name: string;
  status: string | null;
  /** The records it was turned into. */
  became: Partial<Record<LeadTarget, string>>;
}

/** The reasons a disqualified lead may carry (crm pack 0005's lead lifecycle). */
export const DISQUALIFY_REASONS = [
  'no_budget', 'no_need', 'no_authority', 'bad_timing', 'competitor', 'unreachable', 'duplicate', 'other',
] as const;
export type DisqualifyReason = (typeof DISQUALIFY_REASONS)[number];

function recordData(r: unknown): Record<string, unknown> {
  const data = (r as { data?: unknown } | null)?.data;
  return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

/** D3-T3: the lead conversion routes (D3-T2) and the lead reads around them. */
@Injectable({ providedIn: 'root' })
export class LeadConvertApiService {
  private readonly sdk = inject(SdkService);

  lead(id: string): Observable<LeadHead> {
    return this.sdk.get<{ id: string; row_version: number; data: unknown }>(`/api/v1/lead/${encodeURIComponent(id)}`).pipe(
      map(r => {
        const data = recordData(r);
        const text = (field: string) => (typeof data[field] === 'string' && data[field] ? data[field] : undefined);
        return {
          id: r.id,
          row_version: Number(r.row_version ?? 0),
          name: text('name') ?? r.id,
          status: text('lead_status') ?? null,
          became: { account: text('converted_account_ref'), contact: text('converted_contact_ref'), opportunity: text('converted_opportunity_ref') },
        };
      }),
    );
  }

  preview(id: string): Observable<LeadConvertPreview> {
    return this.sdk.get<LeadConvertPreview>(`/api/v1/sales/leads/${encodeURIComponent(id)}/convert`);
  }

  convert(id: string, body: LeadConvertBody, rowVersion: number): Observable<LeadConverted> {
    return this.sdk.post<LeadConverted>(`/api/v1/sales/leads/${encodeURIComponent(id)}/convert`, { body }, {
      ifMatch: rowVersion,
    });
  }

  undo(conversionId: string): Observable<LeadConversionUndone> {
    return this.sdk.post<LeadConversionUndone>(
      `/api/v1/sales/lead-conversions/${encodeURIComponent(conversionId)}/undo`, { body: {} },
    );
  }

  /** Moves the lead to `disqualified` with its reason, in one update (the state model checks the reason). */
  disqualify(id: string, reason: DisqualifyReason, rowVersion: number): Observable<unknown> {
    return this.sdk.patch(
      `/api/v1/lead/${encodeURIComponent(id)}`,
      { body: { lead_status: 'disqualified', disqualify_reason: reason }, ifMatch: rowVersion },
    );
  }
}
