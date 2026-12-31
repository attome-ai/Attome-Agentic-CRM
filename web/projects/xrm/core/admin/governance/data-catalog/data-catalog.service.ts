import { Injectable, inject } from '@angular/core';
import { LangService, type Page, SdkService } from '@attome/base';
import type { FieldProfile } from '@attome/xrm/core/admin/data';
import { type Observable, of, switchMap } from 'rxjs';

import type { NamedDefinition } from '../definition-names';

/** What the catalogue lists, what people look for most first. */
export const ASSET_KINDS = ['entity', 'attribute', 'option_set', 'dashboard', 'report', 'metric', 'view', 'saved_query', 'flow', 'agent_tool'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** One thing in the catalogue (docs/data-catalog.md). */
export interface CatalogAsset {
  id: string;
  kind: AssetKind;
  /** The API name of a record type, `type.field` of a field or its choices, the code of an agent's action, else an id. */
  ref: string;
  /** The record type it is about. */
  parent_ref: string | null;
  name_en: string | null;
  name_ar: string | null;
  description_en: string | null;
  description_ar: string | null;
  description_status: 'missing' | 'draft' | 'reviewed';
  domain_ref: string | null;
  /** How sensitive a field is. */
  label: string | null;
  /** The key of its node in the lineage. */
  node: string | null;
  row_version: number;
  updated_at: string;
}

/** One value to narrow the list to, and how many it leaves. */
export interface CatalogFacet { value: string; name: string | null; count: number }
export const NARROWS = ['kind', 'domain', 'label'] as const;
export type Narrows = (typeof NARROWS)[number];
export interface CatalogSearch extends Page<CatalogAsset> { facets: Record<Narrows, CatalogFacet[]> }
export type CatalogWanted = Partial<Record<Narrows | 'q', string | null>>;

/** Something that uses an asset: a view, a flow, a widget of a dashboard. */
export interface AssetUse extends NamedDefinition {
  /** The fields it uses, as far as it names them. */
  attributes: string[];
  whole_entity: boolean;
  since: string;
}

export interface CatalogField {
  asset_id: string | null;
  logicalname: string;
  name: string;
  field_type: string;
  label: string | null;
  is_required: boolean;
  /** Listed so that access can be asked for; nothing else about it is told. */
  hidden: boolean;
}

export interface CatalogRequest {
  id: string;
  asset_id: string;
  requester_id: string;
  reason: string;
  status: 'pending' | 'granted' | 'refused' | 'withdrawn';
  decided_by: string | null;
  decided_at: string | null;
  /** A second administrator has to approve the grant first. */
  approval_request_id: string | null;
  created_at: string;
}
export interface CatalogRequestItem extends CatalogRequest {
  asset: CatalogAsset;
  /** It waits, and this person may give it: nobody gives what they asked for themselves. */
  can_grant: boolean;
}
export interface AccessRole { id: string; name: string; description: string | null; privileges: number }

/** Everything about one asset. What does not go with its kind is null. */
export interface CatalogPage {
  asset: CatalogAsset;
  domain: { id: string; name: string; description: string | null; stewards: string[] } | null;
  fields: CatalogField[] | null;
  terms: { id: string; term: string | null; definition: string | null; status: string | null }[] | null;
  quality: { dimension: string; score: number; period: string; computed_at: string }[] | null;
  profile: { row_count: number; completed_at: string | null; fields: FieldProfile[] } | null;
  lineage: AssetUse[] | null;
  usage: { record_count: number; last_write_at: string | null; search_impressions_30d: number; readers: Record<string, number>; unused: boolean; computed_at: string } | null;
  certification: { status: string; certified_by: string | null; certified_at: string } | null;
  history: { change_kind: string; created_at: string }[] | null;
  my_request: CatalogRequest | null;
}

/** A field about people, and what uses it. */
export interface PersonalField {
  asset_id: string | null;
  entity: string;
  attribute: string;
  entity_name: string;
  attribute_name: string;
  label: string;
  used_by: AssetUse[];
}

/** An asset by its id, or by what it stands for. */
export type AssetAddress = { id: string } | { kind: string; ref: string };

/** The most uses of an asset the server lists. */
export const MOST_USES = 200;

const ASSETS = '/api/v1/catalog/assets';
const REQUESTS = '/api/v1/catalog/access-requests';

/** The data catalogue: what data there is, what uses it, and who asks for access to it. */
@Injectable({ providedIn: 'root' })
export class DataCatalogService {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  find(wanted: CatalogWanted, page: number, page_size: number): Observable<CatalogSearch> {
    const { q, kind, domain, label } = wanted;
    return this.sdk.get<CatalogSearch>(ASSETS, { query: { q: q || null, kind: kind || null, domain: domain || null, label: label || null, page, page_size, locale: this.locale() } });
  }

  /** The page of one asset; null when the catalogue does not hold it. */
  open(address: AssetAddress): Observable<CatalogPage | null> {
    const page = (id: string) => this.sdk.get<CatalogPage>(`${ASSETS}/${id}`, { query: { locale: this.locale() } });
    if ('id' in address) return page(address.id);
    return this.sdk.get<CatalogSearch>(ASSETS, { query: { kind: address.kind, ref: address.ref, page_size: 1 } })
      .pipe(switchMap(({ items: [asset] }) => (asset ? page(asset.id) : of(null))));
  }

  describe({ id, row_version }: CatalogAsset, body: { description_en: string; description_ar: string }): Observable<CatalogAsset> {
    return this.sdk.patch<CatalogAsset>(`${ASSETS}/${id}/description`, { body, ifMatch: row_version });
  }
  approve({ id, row_version }: CatalogAsset): Observable<CatalogAsset> {
    return this.sdk.post<CatalogAsset>(`${ASSETS}/${id}/description/approve`, {}, { ifMatch: row_version });
  }

  personal(page: number, page_size: number): Observable<Page<PersonalField>> {
    return this.sdk.get<Page<PersonalField>>('/api/v1/catalog/personal-data-map', { query: { page, page_size, locale: this.locale() } });
  }

  ask(asset: string, reason: string): Observable<CatalogRequest> { return this.sdk.post<CatalogRequest>(`${ASSETS}/${asset}/access-requests`, { body: { reason } }); }
  /** The requests this person decides. */
  requests(status: string | null, page: number, page_size: number): Observable<Page<CatalogRequestItem>> {
    return this.sdk.get<Page<CatalogRequestItem>>(REQUESTS, { query: { status, page, page_size } });
  }
  /** The roles that give what a request asks for, and that this person may give. */
  roles(request: string): Observable<Page<AccessRole>> { return this.sdk.get<Page<AccessRole>>(`${REQUESTS}/${request}/roles`); }
  decide(request: string, body: { grant: boolean; role_id?: string; valid_until?: string | null }): Observable<CatalogRequest> {
    return this.sdk.post<CatalogRequest>(`${REQUESTS}/${request}/decide`, { body });
  }

  private locale(): string { return this.lang.intlLocale(); }
}
