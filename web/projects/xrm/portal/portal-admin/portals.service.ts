import { Injectable, inject } from '@angular/core';
import { LangService, type Page, SdkService } from '@attome/base';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { type Comparison, type RightCondition } from '@attome/xrm/core/entity/list';
import { type Observable, map } from 'rxjs';

const PORTALS = '/api/v1/admin/webportals';

export const PORTAL_TYPES = ['authenticated', 'mixed', 'anonymous'] as const;
export type PortalType = typeof PORTAL_TYPES[number];
export const SIGNUP_MODES = ['invite_only', 'domain_allowlist', 'self_service'] as const;

export interface Portal {
  id: string;
  name: string;
  description?: string | null;
  /** Its place in the address: `/p/<keyword>`. */
  keyword: string;
  portal_type: PortalType;
  is_enabled: boolean;
  owning_team_ref: string | null;
  mfa_policy: 'optional' | 'required';
  row_version: number;
}

export interface NewPortal { name: string; keyword: string; portal_type: PortalType; is_enabled: boolean; owning_team_ref: string | null }
export type PortalChange = Partial<Pick<Portal, 'keyword' | 'portal_type' | 'is_enabled' | 'owning_team_ref' | 'mfa_policy'>>;

export interface PortalPerson {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  status: 'invited' | 'active' | 'disabled';
  /** The role they hold; none until one is given. */
  role_id: string | null;
  row_version: number;
}

export interface PortalRole {
  id: string;
  name: string;
  /** The one for people who are not signed in. */
  is_visitor: boolean;
  user_count: number;
}

export type Operator = 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte' | 'in';
export interface StoredCondition {
  field: string;
  operator: Operator;
  value?: unknown;
  /** Compared with whoever is signed in instead of a value: `@portal_user.id`, or `@portal_user.<a link of theirs>`. */
  value_ref?: string | null;
}
export interface FieldRight { field: string; can_read: boolean; can_write: boolean; can_filter: boolean; allow_sensitive?: boolean }

export interface TypeRight {
  can_read: boolean;
  can_create: boolean;
  can_update: boolean;
  can_delete: boolean;
  /** One to three, and all of them must hold. */
  conditions: StoredCondition[];
  fields: FieldRight[];
  /** The fields that find one record when all of them match: two to four, or none. */
  lookup_fields: string[];
}
export type StoredRight = TypeRight & { entity: string };
export type RoleView = PortalRole & { grants: StoredRight[] };

/** Which field of a record type keeps the person who added a record in the portal. */
export interface AddedBy { entity: string; portal_user_field: string | null }

export interface ErasureRequest {
  id: string;
  webportal_user_id: string;
  status: 'open' | 'completed' | 'rejected';
  requested_at: string;
  handled_by: string | null;
  handled_at: string | null;
}

/** Who may make an account, and what holds for everybody who has one. It is stored as a whole. */
export interface AccountPolicy {
  signup_mode: typeof SIGNUP_MODES[number];
  signup_domains: string[];
  signup_role_ref: string | null;
  oidc_providers: string[];
  terms_version: string | null;
  privacy_version: string | null;
  editable_profile_fields: string[];
  page_size_cap: number;
  allowed_cidrs: string[];
  records_rpm: number;
  username_min_len: number;
  username_max_len: number;
  username_blocked_words: string[];
  username_reserved: string[];
  trusted_server_login: boolean;
  row_version: number;
}

/** What was put into the copy of a person's data. */
export interface DataCopy { id: string; scopes: { exported_rows: number }[] }

/** The people of portals are records of this type. */
export const PORTAL_PERSON = 'webportal_user';
export const PORTAL = 'webportal';
/** The most conditions a right has. */
export const MOST_CONDITIONS = 3;

/** What no portal may open, whatever its roles say; the server refuses it too. */
const NEVER_STARTING = ['audit_', 'ai_', 's2s_', 'notification_', 'integration_', 'webportal'];
const NEVER = new Set([
  'organization', 'team', 'user_account', 'user_account_mm_team', 'user_account_mm_privilege', 'privilege', 'role', 'api_key', 'authentication_type', 'license', 'note', 'activity',
  'communication', 'communication_event', 'follow', 'tag_category', 'tag_item', 'glossary_term', 'record_relationship', 'profiler_finding', 'autovalue', 'reminder', 'saved_search',
]);
/** Whether a portal's role can open a record type at all. */
export function canBeOpened(type: string): boolean { return !NEVER.has(type) && !NEVER_STARTING.some(start => type.startsWith(start)); }

const OPERATORS: Record<Exclude<Comparison, 'rule'>, Operator> = { is: 'eq', isNot: 'ne', more: 'gt', less: 'lt', atLeast: 'gte', atMost: 'lte', oneOf: 'in' };

/** A condition with a value, as the server keeps it. */
export function toStored({ field, compare, value }: RightCondition): StoredCondition { return { field, operator: OPERATORS[compare as keyof typeof OPERATORS], value }; }
/** The conditions of a right that compare with a value, not with whoever is signed in. */
export function fixedOf(conditions: readonly StoredCondition[]): RightCondition[] {
  const words = Object.entries(OPERATORS) as [Comparison, Operator][];
  return conditions.filter(one => !one.value_ref).map(({ field, operator, value }) => ({ field, compare: words.find(([, stored]) => stored === operator)?.[0] ?? 'is', value }));
}

/** The web portals, and what their people may see. */
@Injectable({ providedIn: 'root' })
export class PortalsService {
  private readonly sdk = inject(SdkService);

  all(): Observable<Portal[]> { return this.sdk.getAllPages<Portal>(PORTALS); }
  read(id: string): Observable<Portal> { return this.sdk.get<Portal>(`${PORTALS}/${id}`); }
  create(body: NewPortal): Observable<Portal> { return this.sdk.post<Portal>(PORTALS, { body }); }
  change({ id, row_version }: Portal, change: PortalChange): Observable<Portal> { return this.sdk.patch<Portal>(`${PORTALS}/${id}/settings`, { body: { ...change, row_version } }); }

  people(portal: string, page: number, size: number): Observable<Page<PortalPerson>> { return this.sdk.get<Page<PortalPerson>>(`${PORTALS}/${portal}/users`, { query: { page: `${page}`, page_size: `${size}` } }); }
  addPerson(portal: string, body: { name: string; email?: string; username?: string }): Observable<PortalPerson> { return this.sdk.post<PortalPerson>(`${PORTALS}/${portal}/users`, { body }); }
  invite(portal: string, person: string): Observable<{ expires_at: string }> { return this.sdk.post<{ expires_at: string }>(`${PORTALS}/${portal}/users/${person}/invite`, { body: {} }); }
  block(portal: string, person: string, on: boolean): Observable<PortalPerson> { return this.sdk.post<PortalPerson>(`${PORTALS}/${portal}/users/${person}/${on ? 'disable' : 'enable'}`, { body: {} }); }
  setRole(portal: string, person: string, role: string | null): Observable<void> {
    const path = `${PORTALS}/${portal}/users/${person}/role`;
    return role ? this.sdk.put<void>(path, { body: { role_id: role } }) : this.sdk.delete(path);
  }
  copyData(portal: string, person: string): Observable<DataCopy> { return this.sdk.post<DataCopy>(`${PORTALS}/${portal}/users/${person}/export`, { body: {} }); }
  erase(portal: string, person: string): Observable<unknown> { return this.sdk.post(`${PORTALS}/${portal}/users/${person}/erase`, { body: {} }); }

  roles(portal: string): Observable<PortalRole[]> { return this.sdk.get<Page<PortalRole>>(`${PORTALS}/${portal}/roles`).pipe(map(page => page.items)); }
  role(portal: string, role: string): Observable<RoleView> { return this.sdk.get<RoleView>(`${PORTALS}/${portal}/roles/${role}`); }
  addRole(portal: string, name: string, visitors: boolean): Observable<PortalRole> { return this.sdk.post<PortalRole>(`${PORTALS}/${portal}/roles`, { body: { name, is_visitor: visitors } }); }
  renameRole(portal: string, role: string, name: string): Observable<unknown> { return this.sdk.patch(`${PORTALS}/${portal}/roles/${role}`, { body: { name } }); }
  dropRole(portal: string, role: string): Observable<void> { return this.sdk.delete(`${PORTALS}/${portal}/roles/${role}`); }
  open(portal: string, role: string, type: string, right: TypeRight): Observable<void> { return this.sdk.put<void>(`${PORTALS}/${portal}/roles/${role}/grants/${encodeURIComponent(type)}`, { body: right }); }
  close(portal: string, role: string, type: string): Observable<void> { return this.sdk.delete(`${PORTALS}/${portal}/roles/${role}/grants/${encodeURIComponent(type)}`); }

  addedBy(portal: string): Observable<AddedBy[]> { return this.sdk.get<Page<AddedBy>>(`${PORTALS}/${portal}/entities`).pipe(map(page => page.items)); }
  setAddedBy(portal: string, type: string, field: string | null): Observable<void> { return this.sdk.put<void>(`${PORTALS}/${portal}/entities/${encodeURIComponent(type)}`, { body: { portal_user_field: field } }); }

  erasures(portal: string, page: number, size: number): Observable<Page<ErasureRequest>> { return this.sdk.get<Page<ErasureRequest>>(`${PORTALS}/${portal}/erasure-requests`, { query: { page: `${page}`, page_size: `${size}` } }); }
  turnDown(portal: string, request: string): Observable<void> { return this.sdk.post<void>(`${PORTALS}/${portal}/erasure-requests/${request}/reject`, { body: {} }); }

  policy(portal: string): Observable<AccountPolicy> { return this.sdk.get<AccountPolicy>(`${PORTALS}/${portal}/auth-policy`); }
  setPolicy(portal: string, policy: AccountPolicy): Observable<AccountPolicy> { return this.sdk.put<AccountPolicy>(`${PORTALS}/${portal}/auth-policy`, { body: policy }); }
}

/** What the portal pages say in more than one place. */
@Injectable({ providedIn: 'root' })
export class PortalWords {
  private readonly lang = inject(LangService);
  private readonly fields = inject(FieldNames);

  /** A condition that leads to whoever is signed in: "Contact is the person’s Contact". */
  theirs(type: string, field: string, ref: string): string {
    const link = ref.replace('@portal_user.', '');
    if (field === 'id') return this.lang.translate('portalAdmin.right.own', { link: this.fields.of(PORTAL_PERSON, link) });
    const name = this.fields.of(type, field);
    return link === 'id' ? this.lang.translate('portalAdmin.right.self', { field: name }) : this.lang.translate('portalAdmin.right.theirs', { field: name, link: this.fields.of(PORTAL_PERSON, link) });
  }
}
