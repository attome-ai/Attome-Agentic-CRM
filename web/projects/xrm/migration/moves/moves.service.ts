import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import { type Observable, switchMap } from 'rxjs';

import type { MappingProblem, ModelMapping, SourceType } from './model-mapping';

/** Records brought over from another system: its connection, what becomes of its types, and the loads. */
export interface Move {
  id: string;
  name: string;
  /** The connected system. */
  source_ref: string;
  created_by: string;
  created_at: string;
  load_status: LoadStatus | null;
  loaded_at: string | null;
}

export type LoadStatus = 'queued' | 'running' | 'loaded' | 'failed' | 'rolled_back';
export type LoadKind = 'full' | 'catch_up' | 'cut_over';

export interface MoveLoad {
  id: string;
  kind: LoadKind;
  status: LoadStatus;
  counts: { entities?: number; rows?: number; rollback?: { undone: number; cancelled: number; busy: number } };
  /** Parts of it that are still being written. */
  unfinished: number;
  error: string | null;
  created_by: string;
  created_at: string;
  started_at: string | null;
}

/** What one load brought into a record type. */
export interface LoadedType {
  entity: string;
  unfinished: number;
  sent: number;
  invalid: number;
  /** The imports that refused rows. */
  refused_in: { id: string; invalid: number }[];
  created: number;
  updated: number;
  /** Of the created records, those still here. */
  live: number;
  /** A few records, with the fields whose value is not what was sent. */
  samples: { record_id: string; mismatched: string[] }[];
}

export interface MoveMapping {
  project_id: string;
  row_version: number;
  source_model: { entities: SourceType[] };
  mapping: ModelMapping;
  problems: MappingProblem[];
}

/** A connected system records can be read from, and which product it is. */
export interface MoveSource { system: string; kind: string }

/** Moves from another system (docs/moving-from-another-system.md). */
@Injectable({ providedIn: 'root' })
export class MovesService {
  private readonly sdk = inject(SdkService);

  list(page: number, page_size: number): Observable<{ items: Move[]; total: number }> {
    return this.sdk.get('/api/v1/admin/migration-projects', { query: { source_kind: 'connector', page, page_size } });
  }

  get(id: string): Observable<Move> { return this.sdk.get(this.path(id)); }

  create(name: string, source_ref: string): Observable<Move> {
    return this.sdk.post('/api/v1/admin/migration-projects', { body: { name, source_kind: 'connector', source_ref } });
  }

  remove(id: string): Observable<void> { return this.sdk.delete(this.path(id)); }

  sources(): Observable<{ items: MoveSource[] }> { return this.sdk.get('/api/v1/admin/migration-sources'); }

  /** What becomes of the source's types; not there before the source was read. */
  mapping(id: string): Observable<MoveMapping> { return this.sdk.get(this.path(id, '/model-mapping')); }

  /** Reads which types and fields the source has, and has the server propose what becomes of each. */
  read(id: string): Observable<MoveMapping> {
    return this.sdk.post<{ source_model: unknown }>(this.path(id, '/source-model'), { body: {} }).pipe(
      switchMap(({ source_model }) => this.sdk.post<MoveMapping>(this.path(id, '/model-mapping/draft'), { body: { source_model } })),
    );
  }

  save(id: string, mapping: ModelMapping, row_version: number): Observable<MoveMapping> {
    return this.sdk.put(this.path(id, '/model-mapping'), { body: { mapping, row_version } });
  }

  /** The latest first. */
  loads(id: string): Observable<{ items: MoveLoad[] }> { return this.sdk.get(this.path(id, '/waves')); }

  /** Loads everything the first time, and after that what changed there; `cut_over` names the last one. */
  start(id: string, cut_over: boolean): Observable<MoveLoad> { return this.sdk.post(this.path(id, '/waves'), { body: { cut_over } }); }

  compare(id: string, load: string): Observable<{ entities: LoadedType[] }> { return this.sdk.get(this.path(id, `/waves/${encodeURIComponent(load)}/compare`)); }

  takeBack(id: string, load: string): Observable<{ busy: number }> { return this.sdk.post(this.path(id, `/waves/${encodeURIComponent(load)}/rollback`)); }

  private path(id: string, part = ''): string { return `/api/v1/admin/migration-projects/${encodeURIComponent(id)}${part}`; }
}
