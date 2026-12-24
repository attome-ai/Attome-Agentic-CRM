import { inject, Injectable } from '@angular/core';
import { Observable, catchError, forkJoin, map, of, switchMap } from 'rxjs';
import { SdkService } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Draft, NOTHING_WRITTEN } from './composer/composer.component';

/** One item of the caller's work (`GET /api/v1/my-work/{provider}`). */
export interface WorkItem {
  provider:      string;
  source_entity: string;
  record_id:     string;
  title:         string;
  state:         string;
  due_date?:     string | null;
}

/** A work queue the caller can open. */
export interface QueueSummary {
  id:   string;
  name: string;
}

/** A conversation waiting on the service desk (a web chat request). */
export interface ConversationSummary {
  id:         string;
  title:      string;
  reference:  string | null;
  created_at: string | null;
}

/** A case as a session shows it. */
export interface CaseView {
  id:   string;
  data: Record<string, unknown>;
  /** What is known about its fields. */
  fields: readonly FieldSchema[];
  /** Where its requester is reached; empty when that is not known. */
  email: string;
}

/** One open session: a case or conversation in its own tab. */
export interface SessionTab {
  key:      string;
  entity:   string;
  recordId: string;
  title:    string;
  /** What the person wrote in this session and has not sent: kept per tab. */
  draft:    Draft;
}

/** Most sessions open at once. */
export const MAX_SESSIONS = 8;

/** The session key of a record. Pure. */
export function sessionKey(entity: string, recordId: string): string {
  return `${entity}:${recordId}`;
}

/**
 * The tabs after opening a record: an open one is kept (with its state), a
 * new one is added at the end, and past [`MAX_SESSIONS`] the oldest is
 * dropped, one with nothing written before one with a draft. Pure.
 */
export function openSession(tabs: SessionTab[], entity: string, recordId: string, title: string): SessionTab[] {
  const key = sessionKey(entity, recordId);
  if (tabs.some(t => t.key === key)) return tabs;
  const next = [...tabs, { key, entity, recordId, title, draft: NOTHING_WRITTEN }];
  if (next.length <= MAX_SESSIONS) return next;
  const dropped = next.slice(0, -1).find(t => !t.draft.body.trim()) ?? next[0];
  return next.filter(t => t !== dropped);
}

/** G5-T1: the workspace's reads, over routes that already exist. */
@Injectable({ providedIn: 'root' })
export class WorkspaceService {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);

  /** The caller's open cases (the `service` My Work provider). */
  myWork(): Observable<WorkItem[]> {
    return this.sdk.get<{ items: WorkItem[] }>('/api/v1/my-work/service', { query: { limit: '50' } })
      .pipe(map(page => page.items ?? []));
  }

  /** The work queues there are. */
  queues(): Observable<QueueSummary[]> {
    return this.sdk.get<{ items: Record<string, unknown>[] }>('/api/v1/service_work_queue', { query: {
      select: 'id,name', sort: 'name', page_size: '100',
    } }).pipe(map(page => (page.items ?? []).map(row => ({ id: String(row['id']), name: text(row['name']) ?? '' }))));
  }

  /** Web chat requests not yet converted, newest first. */
  conversations(): Observable<ConversationSummary[]> {
    return this.sdk.get<{ items: Record<string, unknown>[] }>('/api/v1/service_work_request', { query: {
      select: 'id,title,reference,status,channel,created_at', sort: '-created_at', page_size: '100',
    } }).pipe(map(page => (page.items ?? [])
      .filter(row => row['channel'] === 'web_chat' && (row['status'] === 'new' || row['status'] === 'triaged'))
      .map(row => ({
        id: String(row['id']), title: text(row['title']) ?? '', reference: text(row['reference']), created_at: text(row['created_at']),
      }))));
  }

  /** One case with what its fields are, and where its requester is reached. */
  open(entity: string, id: string): Observable<CaseView> {
    return forkJoin([
      this.sdk.get<{ id: string; data: Record<string, unknown> }>(`/api/v1/${entity}/${id}`),
      this.entities.getSchema(entity),
    ]).pipe(switchMap(([record, schema]) =>
      this.email(record.data['requester_id']).pipe(map(email => ({ id: record.id, data: record.data, fields: schema.fields, email })))));
  }

  private email(person: unknown): Observable<string> {
    if (typeof person !== 'string' || !person) return of('');
    return this.sdk.get<{ items: { email: string }[] }>('/api/v1/people', { query: { id: person } }).pipe(
      map(page => page.items[0]?.email ?? ''),
      // The agent writes the address, as for a requester without an account.
      catchError(() => of('')),
    );
  }
}

function text(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : String(value);
}
