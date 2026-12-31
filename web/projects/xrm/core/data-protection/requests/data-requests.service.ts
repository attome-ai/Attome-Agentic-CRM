import { Injectable, inject } from '@angular/core';
import { ATTOME_CONFIG, type Page, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

const REQUESTS = '/api/v1/admin/dsr/requests';

/** What somebody may ask about their own data, the most usual first. */
export const REQUEST_KINDS = ['access', 'erasure', 'portability', 'rectification', 'restriction', 'objection'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** `GET /api/v1/admin/dsr/requests`: what one person asks about their data. */
export interface DataRequest {
  id: string;
  /** What the person is known by: an address, a phone number, an identity number. */
  subject_reference: string;
  request_type: RequestKind;
  /** The first two wait for an answer; a legal hold stopped the second. */
  status: 'pending' | 'blocked' | 'fulfilled' | 'rejected';
  /** The matter of the legal hold that stopped an erasure. */
  block_reason: string | null;
  requested_by: string;
  requested_at: string;
  due_at: string | null;
  law: string | null;
  fulfilled_at: string | null;
  /** What was done, or why it was turned down. */
  resolution: string | null;
}

/** Records of one type, known by one of its fields. */
export interface DataScope {
  entity_logicalname: string;
  match_attribute: string;
}

/** A field that holds what the person is known by. */
export interface SubjectPlace extends DataScope {
  records: number;
  /** How many of them a legal hold keeps. */
  held: number;
  /** The newest few. */
  record_ids: string[];
}

/** What was done with one record type, or with `memory`, `audit_consent` or `webportal_consent`. */
export interface RequestOutcome {
  entity_logicalname: string;
  records: number;
  withheld: number;
  /** There is a copy to download. */
  file: boolean;
}

/** One request with everything needed to answer it. */
export interface DataRequestPage extends DataRequest {
  places: SubjectPlace[];
  outcome: RequestOutcome[];
  /** A limit on the use of the data was taken back. */
  lifted_at: string | null;
  /** The erasure waits for somebody else's approval. */
  approval_request_id: string | null;
  /** Where copies are stored, when that is not where the data has to stay. */
  copies_leave_region: string | null;
}

/** What came of an erasure: done, stopped by a legal hold, or waiting for approval. */
export interface ErasureAnswer {
  status?: 'fulfilled' | 'blocked';
  approval_pending?: boolean;
}

/** People's requests about their own data (docs/personal-data-requests.md). */
@Injectable({ providedIn: 'root' })
export class DataRequestsService {
  private readonly sdk = inject(SdkService);
  private readonly config = inject(ATTOME_CONFIG);

  list(status: string | null, request_type: string | null, page: number, page_size: number): Observable<Page<DataRequest>> {
    return this.sdk.get<Page<DataRequest>>(REQUESTS, { query: { status, request_type, page, page_size } });
  }

  open(id: string): Observable<DataRequestPage> {
    return this.sdk.get<DataRequestPage>(address(id));
  }

  /** What a place the request did not find by itself holds about the person. */
  place(id: string, { entity_logicalname, match_attribute }: DataScope): Observable<SubjectPlace> {
    return this.sdk.get<SubjectPlace>(`${address(id)}/places`, { query: { entity_logicalname, match_attribute } });
  }

  add(subject_reference: string, request_type: RequestKind): Observable<DataRequest> {
    return this.sdk.post<DataRequest>(REQUESTS, { body: { subject_reference, request_type } });
  }

  /** Makes the copy a person asked to see, or to take elsewhere; `abroad` stores it outside the data's region. */
  copy({ id, request_type }: DataRequest, scopes: readonly DataScope[], abroad: boolean): Observable<unknown> {
    return this.sdk.post(`${address(id)}/fulfill-${request_type}`, { body: { scopes, admin_override: abroad } });
  }

  erase(id: string, scopes: readonly DataScope[]): Observable<ErasureAnswer> {
    return this.sdk.post<ErasureAnswer>(`${address(id)}/fulfill-erasure`, { body: { scopes } });
  }

  limit(id: string, scopes: readonly DataScope[]): Observable<unknown> {
    return this.sdk.post(`${address(id)}/restrict`, { body: { scopes } });
  }

  allowAgain(id: string): Observable<unknown> {
    return this.sdk.post(`${address(id)}/lift`, { body: {} });
  }

  close(id: string, outcome: 'fulfilled' | 'rejected', resolution: string): Observable<DataRequest> {
    return this.sdk.post<DataRequest>(`${address(id)}/close`, { body: { outcome, resolution } });
  }

  /** Where one finished copy is downloaded. */
  file(id: string, name: string): string {
    return `${this.config.apiUrl}${address(id)}/files/${encodeURIComponent(name)}`;
  }
}

function address(id: string): string { return `${REQUESTS}/${encodeURIComponent(id)}`; }
