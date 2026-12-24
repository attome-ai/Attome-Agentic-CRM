import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import { type Observable, map } from 'rxjs';

const ROOT = '/api/v1/admin/s2s/clients';

export const ENVIRONMENTS = ['production', 'staging', 'development', 'test'] as const;
export type Environment = typeof ENVIRONMENTS[number];
/** What a client may do with the records of one type. */
export const RIGHTS = ['read', 'create', 'update', 'delete', 'export', 'bulk'] as const;
export type Right = typeof RIGHTS[number];

export interface ClientSummary {
  id: string;
  /** The name it signs in with. */
  client_id: string;
  name: string;
  status: 'active' | 'suspended' | 'revoked';
  /** Who answers for it. */
  owner_user_ref: string | null;
  purpose: string | null;
  environment: Environment | null;
  expires_at: string | null;
  last_used_at: string | null;
  /** How it can sign in. */
  methods: ('key' | 'public_key' | 'identity_provider')[];
}

export interface ClientKey {
  slot: string;
  public_id: string;
  status: string;
  secret_last4: string | null;
  created_at: string;
  last_used_at: string | null;
}

export type ClientLimit = { id: string; entity_name: string } & Record<`can_${Right}`, boolean>;

export interface IntegrationClient extends Omit<ClientSummary, 'methods'> {
  description: string | null;
  /** The account it works as. */
  service_user_ref: string | null;
  rate_limit_rpm: number;
  max_concurrent: number;
  max_payload_bytes: number;
  auto_disable_days: number;
  allowed_cidrs: string[] | null;
  can_act_as_user: boolean;
  oauth_public_key_set: boolean;
  oauth_scopes: string[];
  row_version: number;
  keys: ClientKey[];
  permissions: ClientLimit[];
}

/** A new key; its secret is told only here. */
export interface NewKey { public_id: string; secret: string }

/** A provider whose tokens let a program in as this client. */
export interface TrustedProvider { id: string; issuer: string; audience: string; subject: string; jwks_uri: string }

export interface ClientRequest {
  id: string;
  method: string;
  path: string;
  status_code: number | null;
  response_time_ms: number | null;
  ip_address: string | null;
  created_at: string;
}

export type ClientChange = Partial<Pick<IntegrationClient,
  'name' | 'description' | 'status' | 'owner_user_ref' | 'purpose' | 'environment' | 'expires_at' | 'rate_limit_rpm' | 'max_concurrent' | 'max_payload_bytes' | 'auto_disable_days' | 'allowed_cidrs'
  | 'can_act_as_user' | 'oauth_scopes'> & { oauth_public_key_pem: string }>;

@Injectable({ providedIn: 'root' })
export class IntegrationClientsService {
  private readonly sdk = inject(SdkService);

  list(): Observable<ClientSummary[]> { return this.sdk.getAllPages<ClientSummary>(ROOT); }
  read(id: string): Observable<IntegrationClient> { return this.sdk.get(`${ROOT}/${id}`); }
  create(client: { client_id: string; name: string } & ClientChange): Observable<IntegrationClient> { return this.sdk.post(ROOT, { body: client }); }
  change({ id, row_version }: IntegrationClient, change: ClientChange): Observable<IntegrationClient> { return this.sdk.patch(`${ROOT}/${id}`, { body: { ...change, row_version } }); }
  remove(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/${id}`); }

  newKey(id: string, slot: string): Observable<NewKey> { return this.sdk.post(`${ROOT}/${id}/keys`, { body: { slot } }); }
  revokeKey(id: string, slot: string): Observable<void> { return this.sdk.delete(`${ROOT}/${id}/keys/${slot}`); }

  limit(id: string, limit: Omit<ClientLimit, 'id'>): Observable<ClientLimit> { return this.sdk.post(`${ROOT}/${id}/permissions`, { body: limit }); }
  unlimit(id: string, type: string): Observable<void> { return this.sdk.delete(`${ROOT}/${id}/permissions/${type}`); }

  providers(id: string): Observable<TrustedProvider[]> { return this.sdk.get<{ items: TrustedProvider[] }>(`${ROOT}/${id}/trusts`).pipe(map(page => page.items)); }
  trust(id: string, provider: Omit<TrustedProvider, 'id'>): Observable<TrustedProvider> { return this.sdk.post(`${ROOT}/${id}/trusts`, { body: provider }); }
  distrust(id: string, provider: string): Observable<void> { return this.sdk.delete(`${ROOT}/${id}/trusts/${provider}`); }

  requests(id: string, page: number, size: number): Observable<{ items: ClientRequest[]; total: number }> {
    return this.sdk.get(`${ROOT}/${id}/logs`, { query: { limit: `${size}`, offset: `${(page - 1) * size}` } });
  }

  /** The roles of the account it works as, those of its teams included. */
  roles(account: string): Observable<{ id: string; name: string }[]> {
    return this.sdk.get<{ configured: { direct_roles: { id: string; name: string }[]; teams: { roles: { id: string; name: string }[] }[] } }>(`/api/v1/admin/security/users/${account}/effective-access`)
      .pipe(map(({ configured: { direct_roles, teams } }) => [...new Map([...direct_roles, ...teams.flatMap(team => team.roles)].map(role => [role.id, role])).values()]));
  }
}
