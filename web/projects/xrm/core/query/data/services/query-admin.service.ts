import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiComponents, SdkService } from '@attome/base';

export interface QueryMeta {
  id:                  string;
  name:                string;
  sql_preview:         string;
  entity_logical_name: string | null;
  is_active:           boolean;
  /** Solution 7 (D-785): the owning layer, typed from the generated `QueryMeta`. */
  owner_layer?: ApiComponents['schemas']['QueryMeta']['owner_layer'];
}

export interface QueryDetail {
  id:                  string;
  name:                string;
  sql_query:           string;
  table_definition:    string;
  entity_logical_name: string | null;
  is_active:           boolean;
  /** P1.1e: when set, query/execute requires this exact privilege key instead of admin-only. */
  required_privilege:  string | null;
  /** P1.1e: raises the read-only transaction's statement_timeout to 5s. */
  is_report:           boolean;
  /** Solution 7 (D-785): the owning layer, typed from the generated `QueryDetail`. */
  owner_layer?: ApiComponents['schemas']['QueryDetail']['owner_layer'];
  /** S4-T9: what the query builder made; such a query has no SQL of its own. */
  query_spec?: Record<string, unknown> | null;
}

export interface CreateQueryBody {
  name?:                string;
  /** Not needed with a `query_spec`. */
  sql_query?:           string;
  query_spec?:          Record<string, unknown>;
  table_definition?:    string;
  entity_logical_name?: string;
  required_privilege?:  string;
  is_report?:           boolean;
}

export interface UpdateQueryBody {
  name?:                string;
  sql_query?:           string;
  query_spec?:          Record<string, unknown>;
  table_definition?:    string;
  entity_logical_name?: string | null;
  required_privilege?:  string;
  is_report?:           boolean;
}

export interface DescribedQueryColumn {
  name:      string;
  data_type: string;
}

@Injectable({ providedIn: 'root' })
export class QueryAdminService {
  private readonly sdk = inject(SdkService);

  listQueries(): Observable<QueryMeta[]> {
    return this.sdk.getAllPages<QueryMeta>('/api/v1/admin/queries');
  }

  getQuery(id: string): Observable<QueryDetail> {
    return this.sdk.get<QueryDetail>(`/api/v1/admin/queries/${id}`);
  }

  /** The columns a text gives. `entityId`: the record type it lists, whose own sensitive fields it may read. */
  describeQuery(sqlQuery: string, entityId?: string): Observable<DescribedQueryColumn[]> {
    return this.sdk.post<DescribedQueryColumn[]>('/api/v1/admin/queries/describe', { body: { sql_query: sqlQuery, entity_logical_name: entityId } });
  }

  createQuery(body: CreateQueryBody): Observable<QueryDetail> {
    return this.sdk.post<QueryDetail>('/api/v1/admin/queries', { body: body });
  }

  updateQuery(id: string, body: UpdateQueryBody): Observable<QueryDetail> {
    return this.sdk.patch<QueryDetail>(`/api/v1/admin/queries/${id}`, { body: body });
  }

  deleteQuery(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/admin/queries/${id}`);
  }
}
