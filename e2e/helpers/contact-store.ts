import type { Page } from '@playwright/test';
import { type Call, journeyApi } from './journey-api';

/**
 * AC5-T5: a contact store for the record journeys: the schema, a view and
 * the generic record routes, answered from memory with the server's wire
 * shapes (`journey-api.ts`).
 */
export const ENTITY = 'contact';
const ENTITY_ID = '01a205b1-2596-769d-ab6b-bb1454800001';
const VIEW_ID = '01a205b1-25ba-761b-be87-2692018b0001';

const FIELDS = [
  ['full_name', 'Full name', true],
  ['email', 'Email', false],
  ['phone', 'Phone', false],
  ['job_title', 'Job title', false],
] as const;

const schema = {
  id: ENTITY_ID,
  name: 'Contact',
  plural_name: 'Contacts',
  primary_name_attribute: 'full_name',
  fields: FIELDS.map(([name, display_name, is_required], i) => ({
    id: `01a205b1-26ca-775e-b702-7f37b36c00${10 + i}`,
    entity_id: ENTITY_ID,
    name,
    display_name,
    field_type: 'text',
    options: null,
    sort_order: i,
    is_required,
    is_sensitive: false,
  })),
  relationships: [],
  business_rules: [],
  allowed_actions: ['read', 'create', 'update', 'delete'],
};

const views = [
  { id: VIEW_ID, name: 'Active contacts', icon: 'las la-table', is_default: true, kind: 'list', view_metadata: {}, scope: 'system', is_mine: false },
];

const columns = FIELDS.map(([name, display_name]) => ({
  name,
  display_name,
  data_type: 'text',
  is_clickable: name === 'full_name',
  is_searchable: true,
  is_sortable: true,
  is_visible: true,
  route_template: '',
}));

interface Row {
  id: string;
  row_version: number;
  created_at: string;
  data: Record<string, unknown>;
}

/** The record store and the calls that change it. */
export class Store {
  readonly rows = new Map<string, Row>();
  /** The recycle bin, by the operation a record was deleted in. */
  private readonly bin = new Map<string, Row[]>();
  readonly writes: string[] = [];
  readonly ifMatch: string[] = [];
  private next = 1;

  add(data: Record<string, unknown>): Row {
    const id = `01a205ad-b7ee-7bcb-a225-${String(this.next++).padStart(12, '0')}`;
    const row = { id, row_version: 0, created_at: new Date().toISOString(), data: { ...data } };
    this.rows.set(id, row);
    return row;
  }

  record(row: Row) {
    return { id: row.id, entity_id: ENTITY_ID, data: { ...row.data, id: row.id }, created_at: row.created_at, updated_at: row.created_at, row_version: row.row_version };
  }

  handle = (call: Call) => {
    const one = new RegExp(`^/api/v1/${ENTITY}/([0-9a-f-]{36})(/hard-delete)?$`).exec(call.path);
    if (call.path === `/api/v1/schema/${ENTITY}`) return { body: schema };
    if (call.path === '/api/v1/views' && call.query.get('entity') === ENTITY) return { body: views };
    if (call.path === `/api/v1/${ENTITY}/record-types` || call.path === '/api/v1/record-templates') return { body: [] };
    if (call.path === `/api/v1/model/entities/${ENTITY}/runtime-form`) return { status: 404, body: { code: 'not_found', status: 404 } };
    if (call.method === 'POST' && call.path === '/api/v1/query/execute') {
      const records = [...this.rows.values()].map(r => ({ ...r.data, id: r.id, row_version: r.row_version, created_at: r.created_at }));
      return {
        body: {
          data: { columns, next_cursor: null, page: 1, page_size: 50, records, total: records.length, total_estimated: false, total_pages: 1 },
          metadata: { can_edit_query: false, entity_logical_name: ENTITY, query_id: VIEW_ID, record_no: 'Active contacts', view_id: VIEW_ID, view_kind: 'list', view_metadata: {} },
        },
      };
    }
    if (call.method === 'POST' && call.path === `/api/v1/${ENTITY}`) {
      const row = this.add(call.body as Record<string, unknown>);
      this.writes.push(`create ${String(row.data['full_name'])}`);
      return { status: 201, body: this.record(row) };
    }
    if (call.method === 'POST' && call.path === `/api/v1/${ENTITY}/delete-impact`) {
      return { body: { cascades: [], blocked_by: [], orphaned: [], hidden_dependents: false, reason_required: false } };
    }
    const undone = /^\/api\/v1\/bin\/operations\/([0-9a-f-]{36})\/restore$/.exec(call.path);
    if (undone && call.method === 'POST') {
      const back = this.bin.get(undone[1]) ?? [];
      this.bin.delete(undone[1]);
      for (const row of back) {
        this.rows.set(row.id, row);
        this.writes.push(`restore ${String(row.data['full_name'])}`);
      }
      return { body: { restored: back.length, failed: [] } };
    }
    if (one) {
      const row = this.rows.get(one[1]);
      if (!row) return { status: 404, body: { code: 'not_found', status: 404 } };
      if (call.method === 'GET') return { body: this.record(row) };
      if (call.method === 'PATCH') {
        this.ifMatch.push(call.ifMatch ?? '');
        Object.assign(row.data, call.body as Record<string, unknown>);
        row.row_version += 1;
        this.writes.push(`update ${String(row.data['full_name'])}`);
        return { body: this.record(row) };
      }
      // A delete moves the record to the recycle bin; only `/hard-delete` is for good.
      if (call.method === 'DELETE') {
        this.rows.delete(row.id);
        if (call.operation && !one[2]) this.bin.set(call.operation, [...(this.bin.get(call.operation) ?? []), row]);
        this.writes.push(`${one[2] ? 'purge' : 'delete'} ${String(row.data['full_name'])}`);
        return { status: 204 };
      }
    }
    return undefined;
  };
}

export async function seeded(page: Page): Promise<{ store: Store; aminaId: string }> {
  const store = new Store();
  const amina = store.add({ full_name: 'Amina Haddad', email: 'amina@example.test', phone: '+966500000001', job_title: 'Buyer' });
  await journeyApi(page, store.handle);
  return { store, aminaId: amina.id };
}
