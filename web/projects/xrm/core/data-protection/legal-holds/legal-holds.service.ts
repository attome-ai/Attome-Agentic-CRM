import { Injectable, inject } from '@angular/core';
import { type Page, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

const HOLDS = '/api/v1/admin/legal-holds';

/** `GET /api/v1/admin/legal-holds`: what a legal matter keeps from being deleted. */
export interface LegalHold {
  id: string;
  entity_logicalname: string;
  /** None: every record of the type is held. */
  record_id: string | null;
  matter_reference: string;
  placed_by: string;
  placed_at: string;
  released_at: string | null;
  /** The people asked to keep what it covers, and how many of them confirmed that. */
  people_told: number;
  people_confirmed: number;
}

/** The answer to a new hold. */
export interface PlacedHold extends LegalHold {
  /** Who looks after the held data. */
  resolved_steward_ref: string | null;
}

export interface NewHold {
  entity_logicalname: string;
  record_id: string | null;
  matter_reference: string;
  user_ids: readonly string[];
}

/** Somebody who was asked to keep what a hold covers. */
export interface HoldPerson {
  user_id: string;
  notified_at: string;
  acknowledged_at: string | null;
}

/** Which holds a list shows. */
export interface HoldsWanted {
  status: 'active' | 'released';
  entity_logicalname: string | null;
  matter: string | null;
}

@Injectable({ providedIn: 'root' })
export class LegalHoldsService {
  private readonly sdk = inject(SdkService);

  list(wanted: HoldsWanted, page: number, page_size: number): Observable<Page<LegalHold>> {
    return this.sdk.get<Page<LegalHold>>(HOLDS, { query: { ...wanted, page, page_size } });
  }

  place(hold: NewHold): Observable<PlacedHold> { return this.sdk.post<PlacedHold>(HOLDS, { body: hold }); }
  release(id: string): Observable<LegalHold> { return this.sdk.post<LegalHold>(`${HOLDS}/${id}/release`, { body: {} }); }
  people(id: string): Observable<HoldPerson[]> { return this.sdk.getAllPages<HoldPerson>(`${HOLDS}/${id}/custodians`); }
  /** Answers with whoever had not been told before. */
  tell(id: string, user_ids: readonly string[]): Observable<string[]> { return this.sdk.post<string[]>(`${HOLDS}/${id}/custodians`, { body: { user_ids } }); }
}
