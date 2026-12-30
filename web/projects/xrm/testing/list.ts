import type { EnvironmentProviders, Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LiveChannel } from '@attome/base';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ListColumn, ListQuery } from '@attome/xrm/core/entity/list';
import {
  AvailableView, ListRequest, QueryColumnDef, QueryExecResponse, QueryFilter, QueryService, ViewAdminService,
} from '@attome/xrm/core/query/data';
import { NEVER, Observable, of } from 'rxjs';
import { vi } from 'vitest';
import { pageProviders } from './page-providers';

export function testView(part: Partial<AvailableView> = {}): AvailableView {
  return { id: 'v1', name: 'All', icon: '', is_default: true, kind: 'list', view_metadata: {}, scope: 'system', is_mine: false, ...part };
}

export function testField(name: string, field_type: FieldSchema['field_type'] = 'text', part: Partial<FieldSchema> = {}): FieldSchema {
  return { id: `f-${name}`, entity_id: 'e1', name, display_name: name, field_type, options: null, sort_order: 0, is_required: false, ...part };
}

/** A choice field and its values. */
export function testChoice(name: string, choices: string[], multi = false): FieldSchema {
  return testField(name, 'choice', { options: { choices, multi } as FieldSchema['options'] });
}

/** A link to records of `target`. */
export function testLink(name: string, target: string, part: Partial<FieldSchema> = {}): FieldSchema {
  return testField(name, 'lookup', { options: { target_entity_id: 't1', target_entity_name: target, display_field: 'name' } as FieldSchema['options'], ...part });
}

export function testColumn(name: string, data_type = 'text', part: Partial<QueryColumnDef> = {}): QueryColumnDef {
  return {
    name, display_name: name, data_type, is_visible: true, is_sortable: true, is_searchable: true, is_clickable: false, route_template: '', ...part,
  } as QueryColumnDef;
}

/** A column as a list draws it. */
export function testListColumn(name: string, type = 'text', part: Partial<ListColumn> = {}): ListColumn {
  return {
    name, label: name, face: 'words', shape: { name, type }, sortable: true, figure: type === 'number' || type === 'currency', shown: true, route: null,
    styles: {}, ...part,
  };
}

/** A list as a test sets it up. */
export interface TestList {
  views?: AvailableView[];
  fields?: FieldSchema[];
  /** What the person may do; everything when absent. */
  allowed?: string[];
  columns?: QueryColumnDef[];
  rows?: Record<string, unknown>[];
  /** How many the list has in all; as many as there are rows when absent. */
  total?: number;
  metadata?: Partial<QueryExecResponse['metadata']>;
}

export function testAnswer({ rows = [], columns, total, metadata }: TestList, page = 1, size = 50): QueryExecResponse {
  return {
    metadata: { query_id: 'q1', view_id: 'v1', record_no: null, entity_logical_name: 'deal', can_edit_query: false, ...metadata },
    data: { records: rows, columns: columns ?? [testColumn('name')], total: total ?? rows.length, page, page_size: size, total_pages: null },
  } as unknown as QueryExecResponse;
}

/**
 * What a list needs in a test: a stubbed server that answers every question
 * with `list.rows`, so change `list` for another answer. `asked` are the
 * questions, one per read.
 */
export function listProviders(list: TestList, entities: object = {}, api: Record<string, unknown> = {}) {
  const asked = vi.fn((request: ListRequest, size: number, _also: readonly QueryFilter[] = []): Observable<QueryExecResponse> =>
    of(testAnswer(list, request.page, size)));
  const schema = {
    id: 'e1', name: 'Deal', plural_name: 'Deals', fields: list.fields ?? [], relationships: [], allowed_actions: list.allowed,
  } as unknown as EntitySchema;
  const providers: (EnvironmentProviders | Provider)[] = [
    ...pageProviders(api),
    ListQuery,
    { provide: ViewAdminService, useValue: { listAvailable: () => of(list.views ?? [testView()]) } },
    { provide: QueryService, useValue: { list: asked } },
    { provide: EntityService, useValue: { getSchema: () => of(schema), ...entities } },
    { provide: LiveChannel, useValue: { watch: () => () => undefined, records: NEVER } },
  ];
  return { asked, schema, providers };
}

/** The list of `entity`, opened and read as far as a component needs it. */
export function openedList(entity = 'deal'): ListQuery {
  const query = TestBed.inject(ListQuery);
  query.open(entity);
  TestBed.tick();
  return query;
}
