import { inject, Injectable } from '@angular/core';
import { type ApiComponents, type Page, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

type Wire = ApiComponents['schemas'];

/** Where the value of one field came from. */
export type MasterProvenance = Wire['MasterProvenance'];
/** One system's version of a record. */
export type SystemVersion = Wire['MasterSystemId'];
/** A version whose values are not valid here; it waits for a decision. */
export type HeldVersion = Wire['MasterHeldContribution'];

/** A record type whose records are built from what several systems send. */
export interface MasterType {
  entity: string;
  source_systems: string[];
  /** Whether the reader may pin, take in, refuse and leave out. */
  may_act: boolean;
}

/** Master data (docs/master-data.md): which system each value came from, and the versions that wait for somebody. */
@Injectable({ providedIn: 'root' })
export class MasterDataService {
  private readonly sdk = inject(SdkService);

  /** The record types that are master data, as far as the reader may see them. */
  types(): Observable<Page<MasterType>> { return this.sdk.get('/api/v1/master/entities'); }

  provenance(entity: string, id: string): Observable<Page<MasterProvenance>> { return this.sdk.get(`${of(entity)}/${id}/provenance`); }
  versions(entity: string, id: string): Observable<Page<SystemVersion>> { return this.sdk.get(`${of(entity)}/${id}/xref`); }

  /** The record a system knows by `number`; refused as not found when there is none the reader may see. */
  find(entity: string, system: string, number: string): Observable<Wire['MasterXrefGolden']> {
    return this.sdk.get(`${of(entity)}/xref`, { query: { system, external_id: number } });
  }

  held(page: number, size: number): Observable<Page<HeldVersion>> {
    return this.sdk.get('/api/v1/master/held', { query: { page: String(page), page_size: String(size) } });
  }

  pin(entity: string, id: string, attribute: string): Observable<unknown> { return this.sdk.post(`${of(entity)}/${id}/pins`, { body: { attribute } }); }
  unpin(entity: string, id: string, attribute: string): Observable<unknown> { return this.sdk.delete(`${of(entity)}/${id}/pins/${encodeURIComponent(attribute)}`); }

  /** Checks a held version again and takes it in when it is valid now. */
  release(entity: string, version: string): Observable<unknown> { return this.sdk.post(`${of(entity)}/contributions/${version}/release`, { body: {} }); }
  reject(entity: string, version: string, reason: string): Observable<unknown> { return this.sdk.post(`${of(entity)}/contributions/${version}/reject`, { body: { reason } }); }
  /** Leaves a version out of its record, which is then worked out again. */
  detach(entity: string, version: string): Observable<unknown> { return this.sdk.post(`${of(entity)}/contributions/${version}/detach`, { body: {} }); }
}

const of = (entity: string) => `/api/v1/master/${encodeURIComponent(entity)}`;
