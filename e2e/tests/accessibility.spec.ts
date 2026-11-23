import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { mockApi } from '../helpers/mock-api';
import { xrmStaticRoutes } from '../helpers/xrm-routes';

/** B22-T1: the pages a visitor reaches before signing in. */
const ROUTES = [
  '/xrm/login',
  '/forgot-password',
  '/register',
  '/reset-password?token=sample',
  '/verify-email?token=sample',
  '/preferences',
  '/pay/sample',
  '/quote/sample',
  '/book/sample',
  '/book/manage/sample',
  '/esign/sample',
  '/approval-link?token=sample',
  '/portal',
];
const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

for (const route of ROUTES) {
  test(`${route} has no AA violations`, async ({ page }) => {
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    const { violations } = await new AxeBuilder({ page }).withTags(AA).analyze();
    const found = violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
    expect(found).toEqual([]);
  });
}

/**
 * B22-T1: every built-in screen behind sign-in, read from the route tree
 * (`helpers/xrm-routes.ts`), over the API mock with empty data. The shell's
 * own reads get their real shapes (the sidebar and apps are arrays, the
 * signed-in user is a record): a screen whose template throws halfway leaves
 * the rest of it blank, which axe would report as unnamed buttons that are
 * not the screen's fault.
 */
const ME = '00000000-0000-7000-8000-000000000001';
const SHELL = {
  '/api/v1/sidebar/get': [],
  '/api/v1/apps': [],
  [`/api/v1/user_account/${ME}`]: { id: ME, row_version: 1, data: { id: ME, timezone: null } },
  '/api/v1/system/status': { read_only: false, degraded: [] },
  '/api/v1/ops/status/banner': null,
};
const SIGNED_IN = [
  ...new Set([...xrmStaticRoutes(), '/xrm/settings', '/xrm/search', '/xrm/security', '/xrm/security/mfa']),
];

/**
 * Screens that cannot render on the mock's empty list body: each reads a
 * response of its own shape, and a template that meets `{ items: [] }` where
 * it expects an object throws during change detection, which leaves the rest
 * of the screen blank (axe then reports unnamed buttons the real screen does
 * not have). Each gets sample data of its wire shape here, and the entity
 * editor, which needs an entity to edit, is opened with one.
 */
const ENTITY_ID = '00000000-0000-7000-8000-0000000000e2';
const attribute = (n: number, name: string, field_type: string, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`, entity_id: ENTITY_ID,
  name, logicalname: name.toLowerCase().replace(/ /g, '_'), field_type, sort_order: n,
  is_active: true, is_required: n === 1, is_sensitive: false, is_filterable: true, is_sortable: true,
  is_write_restricted: false, data_classification: 'internal', sensitivity: 'none', sensitivity_confirmed: true,
  on_target_delete: 'restrict', owner_layer: 'customer', options: null, max_length: null, ...extra,
});
const SAMPLE: Record<string, { path: string; api: Record<string, unknown> }> = {
  '/xrm/admin/license/modules': {
    path: '/xrm/admin/license/modules',
    api: {
      '/api/v1/admin/license/modules': {
        enabled: true,
        modules: [
          { name: 'crm', enabled: true, licensed: true, version: '1.4.0', depends_on: [], active_users_30d: 12 },
          { name: 'marketing', enabled: false, licensed: true, version: '1.2.0', depends_on: ['crm'], active_users_30d: null },
        ],
        projects: [{
          id: '00000000-0000-7000-8000-0000000000f1', name: 'Field Service', is_active: true, row_version: 1,
          areas: [{ id: '00000000-0000-7000-8000-0000000000f2', name: 'Dispatch', is_active: true, row_version: 1 }],
        }],
      },
    },
  },
  '/xrm/admin/project/booking': {
    path: '/xrm/admin/project/booking',
    api: { '/api/v1/query/execute': { data: { records: [] } } },
  },
  '/xrm/marketing/deliverability': {
    path: '/xrm/marketing/deliverability',
    api: {
      '/api/v1/marketing/deliverability/overview': {
        days: 30, bounce_limit: 0.02, complaint_limit: 0.001,
        providers: [{ day: '2026-11-20', mailbox_provider: 'gmail', sent: 1200, delivered: 1180, bounced: 12, complaints: 1 }],
        sends: [{ send_ref: 'newsletter-11', sent: 1200, delivered: 1180, bounced: 12, complaints: 1, opened: 540, clicked: 120 }],
        alerts: [{ day: '2026-11-20', subject: 'gmail', kind: 'bounce_rate', value: 0.03, threshold: 0.02, guidance_key: 'deliverabilityAlert.bounce_rate' }],
        blocklist: [{ target: 'mail.example.test', target_kind: 'domain', list_name: 'spamhaus', listed: false, checked_at: '2026-11-22T06:00:00Z' }],
        dmarc: [{ domain: 'example.test', messages: 500, passed: 490 }],
      },
    },
  },
  '/xrm/documents': {
    path: '/xrm/documents',
    api: {
      '/api/v1/documents/tree': {
        entities: [{ entity_name: 'account', display_name: 'Accounts', document_count: 3 }],
        records: [],
        folders: [{ folder: 'Contracts', document_count: 2, created_at: '2026-10-01T08:00:00Z' }],
        files: [{
          id: '00000000-0000-7000-8000-0000000000d1', name: 'Agreement.pdf', row_version: 1, size_bytes: 20480,
          created_at: '2026-10-01T08:00:00Z', modified_at: '2026-10-02T08:00:00Z', file: null, source_field: null,
        }],
      },
    },
  },
  '/xrm/admin/entity': {
    path: `/xrm/admin/entity?id=${ENTITY_ID}`,
    api: {
      [`/api/v1/admin/entities/${ENTITY_ID}`]: {
        id: ENTITY_ID, name: 'Account', logicalname: 'account', is_active: true, is_append_only: false,
        is_reference_data: false, owner_layer: 'customer', storage_mode: 'table', category: 'sales',
        business_key: null, business_key_index: null, business_key_index_state: 'none', extends_entity_id: null,
        primary_name_attribute: 'name', master_data: { is_master: false, hub_style: null },
        attributes: [
          attribute(1, 'Name', 'text', { max_length: 200 }),
          attribute(2, 'Industry', 'choice', { options: { choices: ['retail', 'health'], multi: false } }),
          attribute(3, 'Annual revenue', 'currency'),
        ],
      },
      [`/api/v1/admin/entities/${ENTITY_ID}/labels`]: [],
      [`/api/v1/admin/entities/${ENTITY_ID}/health`]: {
        entity: 'account', live_rows: 1250, dead_rows: 12, dead_ratio: 0.01, growth_rows_7d: 40,
        total_bytes: 524288, last_autovacuum: '2026-11-22T03:00:00Z', lookups_without_index: [], unused_indexes: [],
      },
      [`/api/v1/admin/entities/${ENTITY_ID}/index-proposals`]: { available: true, proposals: [], reason: null },
      [`/api/v1/admin/entities/${ENTITY_ID}/partition`]: { entity: 'account', storage_mode: 'standard', old_table_kept: false, run: null },
      '/api/v1/query/execute': { data: { records: [] } },
    },
  },
};

for (const route of SIGNED_IN) {
  test(`${route} has no AA violations when signed in`, async ({ page }) => {
    const sample = SAMPLE[route];
    await mockApi(page, { ...SHELL, ...sample?.api });
    await page.goto(sample?.path ?? route);
    await page.waitForLoadState('networkidle');
    const { violations } = await new AxeBuilder({ page }).withTags(AA).analyze();
    const found = violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
    expect(found).toEqual([]);
  });
}

/** B22-T1: screens showing records, from the API mock with sample data. */
const RECORD_ID = '00000000-0000-7000-8000-0000000000a1';
const ACCOUNT_SCHEMA = {
  id: '00000000-0000-7000-8000-0000000000e1', name: 'account', plural_name: 'accounts',
  relationships: [], business_rules: [], allowed_actions: ['read', 'create', 'update', 'delete'],
  fields: [
    { id: 'f1', entity_id: 'e1', name: 'name', display_name: 'Name', field_type: 'text', options: null, sort_order: 1, is_required: true },
    { id: 'f2', entity_id: 'e1', name: 'industry', display_name: 'Industry', field_type: 'choice', options: { choices: ['retail', 'health'], multi: false }, sort_order: 2, is_required: false },
    { id: 'f3', entity_id: 'e1', name: 'annual_revenue', display_name: 'Annual revenue', field_type: 'currency', options: null, sort_order: 3, is_required: false },
    { id: 'f4', entity_id: 'e1', name: 'is_partner', display_name: 'Partner', field_type: 'bool', options: null, sort_order: 4, is_required: false },
  ],
};
const ACCOUNT = {
  id: RECORD_ID, entity_id: ACCOUNT_SCHEMA.id, row_version: 3,
  data: {
    id: RECORD_ID, name: 'شركة النخيل Palm Co', industry: 'retail', annual_revenue: 1250000, is_partner: true,
    created_at: '2026-10-01T08:00:00Z', modified_at: '2026-11-01T09:30:00Z', row_version: 3,
  },
};
const RECORD_ROUTES: { name: string; path: string }[] = [
  { name: 'record list', path: '/xrm/entity/account/list' },
  { name: 'record form', path: `/xrm/entity/account/form?id=${RECORD_ID}` },
];

for (const screen of RECORD_ROUTES) {
  test(`${screen.name} with records has no AA violations`, async ({ page }) => {
    await mockApi(page, {
      '/api/v1/schema/account': ACCOUNT_SCHEMA,
      '/api/v1/account': { items: [ACCOUNT.data, { ...ACCOUNT.data, id: `${RECORD_ID.slice(0, -1)}2`, name: 'Cedar Health' }] },
      [`/api/v1/account/${RECORD_ID}`]: ACCOUNT,
    });
    await page.goto(screen.path);
    await page.waitForLoadState('networkidle');
    const { violations } = await new AxeBuilder({ page }).withTags(AA).analyze();
    const found = violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
    expect(found).toEqual([]);
  });
}
