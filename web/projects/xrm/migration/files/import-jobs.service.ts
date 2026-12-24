import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

export type ImportStatus =
  | 'uploaded' | 'staged' | 'validated' | 'awaiting_approval' | 'applying' | 'applied' | 'failed' | 'undoing' | 'undone' | 'cancelled';

/** What happens to a row whose record is here already, and to one whose is not. */
export type MatchMode = 'create' | 'update' | 'upsert';

/** What one column of the file fills. */
export interface ColumnRule {
  source?: string | null;
  target?: string | null;
  skip?: boolean;
  /** Cut into several fields; only a program sets this up. */
  split?: { separator: string; targets: string[] } | null;
  constant?: unknown;
}

export interface ImportMapping {
  columns?: ColumnRule[];
  lookups?: Record<string, unknown>;
  ignore_missing_links?: boolean;
}

/** Why an import stopped: a code and what it is about. */
export interface ImportFault {
  code: string;
  line?: number;
  sheet?: string;
  rows?: number;
  columns?: number;
  most?: number;
  reason?: string;
}

/** What is known so far: how many rows were read, checked, written, taken back. */
export interface ImportCounts {
  staged?: number;
  create?: number;
  update?: number;
  skip?: number;
  invalid?: number;
  duplicates?: number;
  /** Columns whose values go nowhere. */
  ignored_columns?: string[];
  applied?: number;
  apply_failed?: number;
  undo?: { reverted: number; skipped: number; skipped_rows?: { row_no: number; record_id: string }[] };
  fault?: ImportFault;
  /** When an import that was started begins: once the quiet hours are over. */
  waits_until?: string;
  /** Its rows came with a move from another system, not from a file. */
  source?: 'migration';
}

export interface ImportJob {
  id: string;
  entity_logicalname: string;
  file_name: string;
  status: ImportStatus;
  counts: ImportCounts;
  mapping: ImportMapping;
  match_mode: MatchMode;
  match_columns: string[];
  all_or_nothing: boolean;
  triggers_on: boolean;
  created_by: string;
  created_at: string;
  finished_at: string | null;
  row_version: number;
}

/** A column of the file, a few of its values, and the field it seems to fill. */
export interface ImportColumn {
  name: string;
  samples: string[];
  masked: boolean;
  suggested: string | null;
}

export interface RowProblem { field: string; code: string }

export interface ImportRow {
  row_no: number;
  status: 'pending' | 'valid' | 'invalid' | 'applied' | 'skipped';
  action: 'create' | 'update' | 'skip' | null;
  mapped: Record<string, unknown> | null;
  error: { errors?: RowProblem[]; duplicates?: string[]; duplicate_of_row?: number | null } | null;
  /** What the file says for each field with a problem. */
  given: Record<string, string>;
}

/** Which rows to show: the first ones, those with problems, those that seem to be here already. */
export type RowsWanted = 'first' | 'problems' | 'duplicates';

export interface ImportChoices {
  mapping: ImportMapping;
  match_mode: MatchMode;
  match_columns: string[];
  all_or_nothing: boolean;
  triggers_on: boolean;
}

export type ImportStep = 'dry-run' | 'apply' | 'undo' | 'cancel';

/** Records brought in from a file (docs/imports-and-exports.md). */
@Injectable({ providedIn: 'root' })
export class ImportJobsService {
  private readonly sdk = inject(SdkService);

  /** The imports of every record type, the latest first. */
  recent(page: number, page_size: number): Observable<{ items: ImportJob[]; total: number }> {
    return this.sdk.get('/api/v1/admin/imports', { query: { page, page_size } });
  }

  get(entity: string, id: string): Observable<ImportJob> { return this.sdk.get(this.path(entity, id)); }

  columns(entity: string, id: string): Observable<{ columns: ImportColumn[] }> { return this.sdk.get(this.path(entity, id, '/columns')); }

  rows(entity: string, id: string, wanted: RowsWanted, limit: number): Observable<{ rows: ImportRow[]; masked: string[] }> {
    return this.sdk.get(this.path(entity, id, '/preview'), {
      query: { limit, status: wanted === 'problems' ? 'invalid' : undefined, duplicates: wanted === 'duplicates' || undefined },
    });
  }

  /** Reads the file and stops there; the same file again answers the import it already has. */
  upload(entity: string, file: File, options: { encoding?: string; sheet?: string; source_job_id?: string }): Observable<{ job_id: string; existing: boolean }> {
    const body = new FormData();
    body.append('file', file, file.name);
    body.append('options', JSON.stringify({ ...options, stage_only: true }));
    return this.sdk.post(`/api/v1/${encodeURIComponent(entity)}/imports`, { body });
  }

  change(entity: string, id: string, choices: ImportChoices): Observable<ImportJob> { return this.sdk.patch(this.path(entity, id), { body: choices }); }

  run(entity: string, id: string, step: ImportStep): Observable<{ status: ImportStatus }> { return this.sdk.post(this.path(entity, id, `/${step}`)); }

  /** What the assistant makes of the columns. */
  suggest(id: string): Observable<{ result?: { columns?: { column: string; attribute: string | null }[] } | null }> {
    return this.sdk.post('/api/v1/actions/import.propose_mapping/invoke', { body: { args: { job_id: id } } });
  }

  /** Where the rows with problems are downloaded, as a file to correct. */
  problemsAddress(entity: string, id: string): string { return this.path(entity, id, '/errors'); }

  private path(entity: string, id: string, part = ''): string {
    return `/api/v1/${encodeURIComponent(entity)}/imports/${encodeURIComponent(id)}${part}`;
  }
}
