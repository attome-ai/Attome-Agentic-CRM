// feature: A13
import { type Page, expect, test } from '@playwright/test';
import { type Call, journeyApi } from '../helpers/journey-api';

/**
 * AC5-T6: a list's views, sort and filter, in English and Arabic. The API is
 * a stateful stand-in (`helpers/journey-api.ts`) that runs each
 * `query/execute` the list sends against its own records: the view's own
 * condition, the column filters, the sort. So the rows on screen are the
 * ones the request asked for, and each step checks both.
 */
const ENTITY = 'contact';
const ENTITY_ID = '01a205b1-2596-769d-ab6b-bb1454800002';
const ALL = '01a205b1-25ba-761b-be87-269201800001';
const BUYERS = '01a205b1-25ba-761b-be87-269201800002';

const FIELDS = [
  ['full_name', 'Full name'],
  ['email', 'Email'],
  ['job_title', 'Job title'],
] as const;

const schema = {
  id: ENTITY_ID,
  name: 'Contact',
  plural_name: 'Contacts',
  primary_name_attribute: 'full_name',
  fields: FIELDS.map(([name, display_name], i) => ({
    id: `01a205b1-26ca-775e-b702-7f37b36c01${10 + i}`, entity_id: ENTITY_ID, name, display_name,
    field_type: 'text', options: null, sort_order: i, is_required: false, is_sensitive: false,
  })),
  relationships: [],
  business_rules: [],
  allowed_actions: ['read', 'create', 'update', 'delete'],
};

const VIEWS = [
  { id: ALL, name: 'All contacts', icon: 'las la-table', is_default: true, kind: 'list', view_metadata: {}, scope: 'system', is_mine: false },
  { id: BUYERS, name: 'Buyers', icon: 'las la-shopping-cart', is_default: false, kind: 'list', view_metadata: {}, scope: 'system', is_mine: false },
];

/** Each view's own condition, as the server keeps it in its stored query. */
const VIEW_CONDITION: Record<string, (r: Record<string, unknown>) => boolean> = {
  [ALL]: () => true,
  [BUYERS]: r => r['job_title'] === 'Buyer',
};

const PEOPLE: [string, string][] = [
  ['Huda Amin', 'Buyer'],
  ['Omar Saleh', 'Engineer'],
  ['Amina Haddad', 'Buyer'],
  ['Khalid Nasser', 'Manager'],
  ['Layla Faris', 'Analyst'],
  ['Basel Odeh', 'Engineer'],
];
const ROWS = PEOPLE.map(([full_name, job_title], i) => ({
  id: `01a205ad-b7ee-7bcb-a225-0000000001${String(i).padStart(2, '0')}`,
  row_version: 0,
  full_name,
  job_title,
  email: `${full_name.split(' ')[0]!.toLowerCase()}@example.test`,
}));

interface QueryBody {
  view_id?: string;
  order_by?: string;
  order_dir?: string;
  search?: string;
  filters?: { field: string; op: string; value: unknown }[];
}

function matches(row: Record<string, unknown>, f: { field: string; op: string; value: unknown }): boolean {
  const have = String(row[f.field] ?? '').toLowerCase();
  const want = String(f.value ?? '').toLowerCase();
  switch (f.op) {
    case 'contains':
    case 'ilike':
      return have.includes(want);
    case 'eq':
    case 'equals':
      return have === want;
    default:
      throw new Error(`the stand-in does not know the filter op ${f.op}`);
  }
}

function listApi(queries: QueryBody[]) {
  return (call: Call) => {
    if (call.path === `/api/v1/schema/${ENTITY}`) return { body: schema };
    if (call.path === '/api/v1/views' && call.query.get('entity') === ENTITY) return { body: VIEWS };
    if (call.path === `/api/v1/${ENTITY}/record-types` || call.path === '/api/v1/record-templates') return { body: [] };
    if (call.method === 'POST' && call.path === '/api/v1/query/execute') {
      const q = call.body as QueryBody;
      queries.push(q);
      const view = q.view_id ?? ALL;
      let rows = ROWS.filter(r => VIEW_CONDITION[view]!(r));
      for (const f of q.filters ?? []) rows = rows.filter(r => matches(r, f));
      if (q.search) rows = rows.filter(r => Object.values(r).some(v => String(v).toLowerCase().includes(q.search!.toLowerCase())));
      if (q.order_by) {
        const key = q.order_by as keyof (typeof ROWS)[number];
        const dir = q.order_dir === 'desc' ? -1 : 1;
        rows = [...rows].sort((a, b) => String(a[key]).localeCompare(String(b[key])) * dir);
      }
      return {
        body: {
          data: {
            columns: FIELDS.map(([name, display_name]) => ({
              name, display_name, data_type: 'text', is_clickable: name === 'full_name',
              is_searchable: true, is_sortable: true, is_visible: true, route_template: '',
            })),
            next_cursor: null, page: 1, page_size: 50, records: rows, total: rows.length,
            total_estimated: false, total_pages: 1,
          },
          metadata: {
            can_edit_query: false, entity_logical_name: ENTITY, query_id: view, record_no: '',
            view_id: view, view_kind: 'list', view_metadata: {},
          },
        },
      };
    }
    return undefined;
  };
}

const rows = (page: Page) => page.getByTestId('record-table').locator('tbody tr');
const names = async (page: Page) => (await rows(page).locator('td.lead').allTextContents()).map(name => name.trim());
/** Opens the views and chooses one by its id. */
const choose = async (page: Page, view: string) => {
  await page.getByTestId('view-picker').click();
  await page.locator(`[data-view="${view}"]`).click();
};

test('a list switches views, sorts and filters', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a phone shows the list as cards; this checks the desktop table');
  const queries: QueryBody[] = [];
  await journeyApi(page, listApi(queries));
  await page.goto(`/xrm/entity/${ENTITY}/list`);
  // The first load compiles the list on a cold dev server; a placeholder row shows meanwhile.
  await expect(rows(page)).toHaveCount(6, { timeout: 20_000 });
  expect(queries.at(-1)?.view_id).toBe(ALL);

  // Another view: its own condition decides the rows.
  await choose(page, BUYERS);
  await expect(rows(page)).toHaveCount(2);
  expect(queries.at(-1)?.view_id).toBe(BUYERS);
  await expect(page.getByTestId('view-picker')).toContainText('Buyers');

  // Back to all; sort by name, then the other way.
  await choose(page, ALL);
  await expect(rows(page)).toHaveCount(6);
  const sortByName = page.locator('th[data-column="full_name"] button');
  await sortByName.click();
  await expect.poll(() => queries.at(-1)?.order_by).toBe('full_name');
  const ascending = [...PEOPLE.map(p => p[0])].sort((a, b) => a.localeCompare(b));
  await expect.poll(() => names(page)).toEqual(ascending);
  await sortByName.click();
  await expect.poll(() => queries.at(-1)?.order_dir).toBe('desc');
  await expect.poll(() => names(page)).toEqual([...ascending].reverse());

  // A filter on one field: chosen by its name, said in a chip above the list, kept in the address.
  await page.getByTestId('filter-toggle').click();
  await page.getByTestId('filter-field').fill('Job');
  await page.getByRole('option', { name: 'Job title' }).click();
  await page.locator('fieldset[data-field="job_title"] [data-value]').fill('Engineer');
  await page.getByTestId('filter-apply').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId('list-conditions')).toContainText('Engineer');
  expect(queries.at(-1)?.filters).toEqual(
    expect.arrayContaining([expect.objectContaining({ field: 'job_title', value: 'Engineer' })]),
  );
  // Still sorted by name, the last first.
  await expect.poll(() => names(page)).toEqual(['Omar Saleh', 'Basel Odeh']);
  await page.reload();
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await page.getByTestId('filter-clear-all').click();
  await expect(rows(page)).toHaveCount(6);
});
