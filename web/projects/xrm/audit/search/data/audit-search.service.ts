import { inject, Injectable } from '@angular/core';
import { ATTOME_CONFIG, type ApiComponents, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

type Wire = ApiComponents['schemas'];
export type AuditSearchRow = Wire['AuditSearchRow'];
/** What an evidence pack covers: a time range, or one record. */
export type EvidencePackRequest = Wire['EvidencePackRequest'];
export type EvidencePack = Wire['EvidencePack'];
export type AuditSearchResponse = Wire['PaginatedResponse_AuditSearchRow'];

export interface AuditSearchFilters {
  entity_name?: string;
  record_id?: string;
  user_id?: string;
  /** The code of an operation (`attome_audit::model::AuditOperation`). */
  operation?: number;
  field_name?: string;
  date_from?: string;
  date_to?: string;
}

export type AuditExportFormat = 'jsonl' | 'cef' | 'csv';

const ROOT = '/api/v1/admin/audit';

/** The audit trail: looking through it, taking it along, and proving it (`attome-audit/src/admin.rs`). */
@Injectable({ providedIn: 'root' })
export class AuditSearchService {
  private readonly sdk = inject(SdkService);
  private readonly config = inject(ATTOME_CONFIG);

  search(filters: AuditSearchFilters, page: number, pageSize: number): Observable<AuditSearchResponse> {
    return this.sdk.get(`${ROOT}/search`, { query: { ...asked({ ...filters }), page: String(page), page_size: String(pageSize) } });
  }

  /** The sealed events of a range or a record, with their proofs and the public keys to check them offline. */
  evidencePack(body: EvidencePackRequest): Observable<EvidencePack> { return this.sdk.post(`${ROOT}/evidence-packs`, { body }); }

  /** The address of a download. It calls the days `from` and `to`, as monitoring systems do. */
  exportUrl({ date_from, date_to, ...rest }: AuditSearchFilters, format: AuditExportFormat): string {
    return `${this.config.apiUrl}${ROOT}/export?${new URLSearchParams(asked({ ...rest, from: date_from, to: date_to, format }))}`;
  }
}

/** Only what was chosen, as text. */
function asked(filters: Record<string, string | number | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(filters).flatMap(([key, value]) => (value === undefined || value === '' ? [] : [[key, String(value)]])));
}
