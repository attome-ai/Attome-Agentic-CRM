import { type Page, expect, test } from '@playwright/test';
import { type Call, journeyApi } from '../helpers/journey-api';

/**
 * AC5-T5: create, edit and delete a record through the generic list and the
 * contact form, in every project (English and Arabic, desktop and phone). The
 * API is an in-memory store (`helpers/journey-api.ts`): the journey proves
 * what the screens send and show, with the wire shapes the server answers.
 */
const ENTITY = 'contact';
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
class Store {
  readonly rows = new Map<string, Row>();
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
      // The form's Delete moves the record to the recycle bin; the list's
      // "Delete selected" deletes it permanently (`/hard-delete`).
      if (call.method === 'DELETE') {
        this.rows.delete(row.id);
        this.writes.push(`${one[2] ? 'purge' : 'delete'} ${String(row.data['full_name'])}`);
        return { status: 204 };
      }
    }
    return undefined;
  };
}

async function seeded(page: Page): Promise<{ store: Store; aminaId: string }> {
  const store = new Store();
  const amina = store.add({ full_name: 'Amina Haddad', email: 'amina@example.test', phone: '+966500000001', job_title: 'Buyer' });
  await journeyApi(page, store.handle);
  return { store, aminaId: amina.id };
}

test('a contact is created, edited and deleted from its form', async ({ page }) => {
  const { store, aminaId } = await seeded(page);

  // The list shows what the store holds.
  await page.goto(`/xrm/entity/${ENTITY}/list`);
  await expect(page.getByText('Amina Haddad')).toBeVisible();

  // Create: a required field left empty is not sent; filled, it is.
  await page.goto(`/xrm/entity/${ENTITY}/form`);
  const submit = page.locator('[data-testid="entity-edit-submit"]');
  await expect(submit).toBeVisible();
  await expect(page.locator('[data-testid="entity-delete"]')).toHaveCount(0);
  await page.locator('#email').fill('omar@example.test');
  await submit.click();
  await expect(page.locator('#full_name')).toBeVisible();
  expect(store.writes).toEqual([]);
  await page.locator('#full_name').fill('Omar Saleh');
  await page.locator('#job_title').fill('Engineer');
  await submit.click();
  await expect.poll(() => store.writes).toEqual(['create Omar Saleh']);
  const omar = [...store.rows.values()].find(r => r.data['full_name'] === 'Omar Saleh');
  expect(omar?.data).toMatchObject({ email: 'omar@example.test', job_title: 'Engineer' });

  // Edit: the form opens the stored values and sends the change with the row version.
  await page.goto(`/xrm/entity/${ENTITY}/form?id=${aminaId}`);
  await expect(page.locator('#full_name')).toHaveValue('Amina Haddad');
  await page.locator('#job_title').fill('Head of buying');
  await submit.click();
  await expect.poll(() => store.writes).toEqual(['create Omar Saleh', 'update Amina Haddad']);
  expect(store.rows.get(aminaId)?.data['job_title']).toBe('Head of buying');
  expect(store.ifMatch).toEqual(['"0"']);

  // Delete from the record: confirm, it goes to the bin, and the list no longer shows it.
  await page.goto(`/xrm/entity/${ENTITY}/form?id=${omar!.id}`);
  await expect(page.locator('#full_name')).toHaveValue('Omar Saleh');
  await page.locator('[data-testid="entity-delete"]').click();
  await page.locator('.attome-dialog-btn-danger').click();
  await expect.poll(() => store.writes.at(-1)).toBe('delete Omar Saleh');
  await expect(page).toHaveURL(new RegExp(`/xrm/entity/${ENTITY}/list`));
  await expect(page.getByText('Amina Haddad')).toBeVisible();
  await expect(page.getByText('Omar Saleh')).toHaveCount(0);
});

test('selected contacts are deleted from the list', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a phone list has no selection; its delete is on the record');
  const { store, aminaId } = await seeded(page);
  await page.goto(`/xrm/entity/${ENTITY}/list`);
  await expect(page.getByText('Amina Haddad')).toBeVisible();
  await page.locator(`[id="check-${aminaId}"]`).check();
  const deleteSelected = page.locator('button.btn-danger');
  await expect(deleteSelected).toBeVisible();
  await deleteSelected.click();
  await page.locator('.attome-dialog-btn-danger').click();
  await expect.poll(() => store.writes).toEqual(['purge Amina Haddad']);
  await expect(page.getByText('Amina Haddad')).toHaveCount(0);
});
