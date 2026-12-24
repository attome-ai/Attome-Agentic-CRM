import { Injectable, inject } from '@angular/core';
import { type Page, SdkService } from '@attome/base';
import { type Observable, map } from 'rxjs';

/** A data domain: the record types somebody looks after, and who does. */
export interface DataDomain {
  id: string;
  name: string;
  description: string | null;
  /** The domain it is a part of. */
  parent_ref: string | null;
  /** Changes to its record types wait for an owner's or steward's approval. */
  governed_change: boolean;
  owners: string[];
  stewards: string[];
  /** How many record types are in it. */
  entities: number;
  row_version: number;
  owner_layer: string;
}

/** What a person does in a domain, whoever answers for it first. */
export const DOMAIN_PARTS = ['owner', 'steward', 'deputy', 'custodian', 'consumer'] as const;
export type DomainPart = (typeof DOMAIN_PARTS)[number];
export interface DomainRole { user_id: string; role: DomainPart }

/** What makes sure of a policy. */
export const ENFORCEMENT_KINDS = ['check', 'attribute_security', 'retention', 'label', 'residency'] as const;
export type EnforcementKind = (typeof ENFORCEMENT_KINDS)[number];
export interface Enforcement { kind: EnforcementKind; target_ref: string }

export interface DomainPolicy {
  id: string;
  name_en: string;
  name_ar: string | null;
  body_en: string;
  body_ar: string | null;
  version: number;
  row_version: number;
  enforcements: Enforcement[];
}
export type PolicyMutation = Pick<DomainPolicy, 'name_en' | 'name_ar' | 'body_en' | 'body_ar' | 'enforcements'>;

export interface PolicyException {
  id: string;
  target_ref: string;
  reason: string;
  status: string;
  expires_at: string | null;
  requested_by: string | null;
}

export interface DomainType { id: string; logicalname: string; name: string; personal_attributes: number; is_master: boolean }
export interface DomainHold { id: string; entity_logicalname: string; record_id: string | null; matter_reference: string; placed_at: string; released_at: string | null }
export interface DomainDataRequest { id: string; subject_reference: string; request_type: string; status: string; requested_at: string; fulfilled_at: string | null }
export interface DomainReport {
  entities: DomainType[];
  classification_breakdown: { general: number; personal: number; sensitive_special_category: number };
  legal_holds: DomainHold[];
  dsr_requests: DomainDataRequest[];
}

export interface DomainScore {
  /** The average of its newest scores, 0 to 100; null while nothing was measured. */
  quality_average: number | null;
  open_items: number;
  overdue_items: number;
  open_exceptions: number;
  policies: number;
  enforced_policies: number;
}

const DOMAINS = '/api/v1/admin/governance/domains';
const POLICIES = '/api/v1/admin/governance/policies';

/** The data domains, their people and their policies (docs/data-governance.md). */
@Injectable({ providedIn: 'root' })
export class DomainsService {
  private readonly sdk = inject(SdkService);

  list(): Observable<DataDomain[]> { return this.sdk.getAllPages<DataDomain>(DOMAINS); }
  create(body: { name: string; description: string; parent_ref: string | null }): Observable<DataDomain> { return this.sdk.post<DataDomain>(DOMAINS, { body }); }
  update(id: string, body: { name: string; description: string; parent_ref: string | null; row_version: number }): Observable<DataDomain> {
    return this.sdk.patch<DataDomain>(`${DOMAINS}/${id}`, { body });
  }
  remove(domain: DataDomain): Observable<void> { return this.sdk.delete(`${DOMAINS}/${domain.id}`, { query: { row_version: String(domain.row_version) } }); }
  /** Whether changes to its record types wait for approval. */
  govern(id: string, governed_change: boolean): Observable<unknown> { return this.sdk.put(`${DOMAINS}/${id}/governed-change`, { body: { governed_change } }); }

  report(id: string): Observable<DomainReport> { return this.sdk.get<DomainReport>(`${DOMAINS}/${id}/report`); }
  score(id: string): Observable<DomainScore> { return this.sdk.get<DomainScore>(`${DOMAINS}/${id}/scorecard`); }

  addTypes(id: string, entity_logicalnames: readonly string[]): Observable<unknown> { return this.sdk.post(`${DOMAINS}/${id}/entities`, { body: { entity_logicalnames } }); }
  removeType(id: string, name: string): Observable<void> { return this.sdk.delete(`${DOMAINS}/${id}/entities/${encodeURIComponent(name)}`); }

  roles(id: string): Observable<DomainRole[]> { return this.sdk.get<Page<DomainRole>>(`${DOMAINS}/${id}/roles`).pipe(map(page => page.items)); }
  giveRole(id: string, role: DomainRole): Observable<unknown> { return this.sdk.put(`${DOMAINS}/${id}/roles`, { body: role }); }
  takeRole(id: string, { user_id, role }: DomainRole): Observable<void> { return this.sdk.delete(`${DOMAINS}/${id}/roles`, { query: { user_id, role } }); }

  policies(domain: string): Observable<DomainPolicy[]> { return this.sdk.get<Page<DomainPolicy>>(POLICIES, { query: { domain } }).pipe(map(page => page.items)); }
  createPolicy(domain_ref: string, body: PolicyMutation): Observable<DomainPolicy> { return this.sdk.post<DomainPolicy>(POLICIES, { body: { domain_ref, ...body } }); }
  updatePolicy(policy: DomainPolicy, body: PolicyMutation): Observable<DomainPolicy> {
    return this.sdk.patch<DomainPolicy>(`${POLICIES}/${policy.id}`, { body: { ...body, row_version: policy.row_version } });
  }
  removePolicy(policy: DomainPolicy): Observable<void> { return this.sdk.delete(`${POLICIES}/${policy.id}`, { query: { row_version: String(policy.row_version) } }); }
  exceptions(policy: string): Observable<PolicyException[]> { return this.sdk.get<Page<PolicyException>>(`${POLICIES}/${policy}/exceptions`).pipe(map(page => page.items)); }
  askException(policy: string, body: { target_ref: string; reason: string; expires_at: string | null }): Observable<unknown> {
    return this.sdk.post(`${POLICIES}/${policy}/exceptions`, { body });
  }
}
