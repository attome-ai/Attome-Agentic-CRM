import { Injectable, inject } from '@angular/core';
import { type Page, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

const ROOT = '/api/v1/admin/events/subscriptions';

/** What can happen to a record. */
export const CHANGES = ['create', 'update', 'delete', 'restore', 'purge'] as const;
/** What a call carries. */
export const CARRIES = ['full', 'changes', 'id'] as const;
/** How a call stands. */
export const DELIVERY_STATES = ['pending', 'delivering', 'delivered', 'failed', 'dead_letter'] as const;
/** The record type a test call names. */
export const TEST_TYPE = 'attome_test';

export interface Webhook {
  id: string;
  name: string;
  is_active: boolean;
  target_url: string | null;
  owner_ref: string;
  created_at: string;
}

export interface WebhookDetail extends Webhook {
  /** `null` for every record type, and for every kind of change. */
  filter_entity_logicalnames: string[] | null;
  filter_operations: string[] | null;
  filter_event_names: string[] | null;
  retry_class: string;
  max_attempts: number;
  payload_shape: string;
  target_auth_header: string | null;
  ordered: boolean;
  external_system: string | null;
  /** When and why it was switched off by itself. */
  paused_at: string | null;
  paused_reason: string | null;
  row_version: number;
}

/** The secret its calls are signed with, in both forms; it is never sent again. */
export interface WebhookSecret {
  id: string;
  webhook_secret: string;
  webhook_secret_standard: string;
}

export interface WebhookDelivery {
  id: string;
  event_entity_logicalname: string;
  event_record_id: string;
  event_operation: string;
  status: string;
  attempts: number;
  last_error: string | null;
  response_status: number | null;
  last_attempted_at: string | null;
  created_at: string;
}

@Injectable({ providedIn: 'root' })
export class WebhooksService {
  private readonly sdk = inject(SdkService);

  list(): Observable<Webhook[]> { return this.sdk.getAllPages<Webhook>(ROOT, { kind: 'webhook' }); }
  read(id: string): Observable<WebhookDetail> { return this.sdk.get<WebhookDetail>(`${ROOT}/${id}`); }
  create(body: Record<string, unknown>): Observable<WebhookSecret> { return this.sdk.post<WebhookSecret>(ROOT, { body: { ...body, kind: 'webhook' } }); }
  change({ id, row_version }: WebhookDetail, body: Record<string, unknown>): Observable<WebhookDetail> {
    return this.sdk.patch<WebhookDetail>(`${ROOT}/${id}`, { body: { ...body, row_version } });
  }
  renewSecret(id: string): Observable<WebhookSecret> { return this.sdk.post<WebhookSecret>(`${ROOT}/${id}/secret/rotate`); }
  remove(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/${id}`); }
  test(id: string): Observable<{ queued: number }> { return this.sdk.post<{ queued: number }>(`${ROOT}/${id}/test`); }
  /** Every call since that moment goes out again. */
  sendAgain(id: string, from: string): Observable<{ queued: number }> { return this.sdk.post<{ queued: number }>(`${ROOT}/${id}/replay`, { body: { from } }); }
  deliveries(id: string, status: string, page: number, size: number): Observable<Page<WebhookDelivery>> {
    return this.sdk.get<Page<WebhookDelivery>>(`${ROOT}/${id}/deliveries`, { query: { ...(status ? { status } : {}), page: String(page), page_size: String(size) } });
  }
}
