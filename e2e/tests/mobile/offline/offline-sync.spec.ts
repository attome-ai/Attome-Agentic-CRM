import { type Page, expect, test } from '@playwright/test';
import { type Call, journeyApi } from '../../../helpers/journey-api';

/**
 * B18-T14: offline use on a phone, end to end in the browser: an edit made
 * offline syncs on reconnect, an edit that clashed with someone else's shows
 * both values to choose from, and a record the person lost access to leaves
 * the device at the next sync.
 *
 * The page runs as the phone app does (a Capacitor bridge stand-in, so the
 * app registers the device and starts its offline sync), against a stateful
 * server stand-in (`helpers/journey-api.ts`): its contacts, the offline
 * profile, pull and push with the server's per-field conflict rule. Pages are
 * opened online, as a person would before losing the network; the network
 * then goes away under the open app (`context.setOffline`).
 */
const ENTITY = 'contact';
const DEVICE = '01a20c00-0000-7000-8000-0000000000d1';
const AMINA = '01a205ad-b7ee-7bcb-a225-0000000003a1';
const OMAR = '01a205ad-b7ee-7bcb-a225-0000000003a2';

const schema = {
  id: '01a205b1-2596-769d-ab6b-bb1454800003',
  name: 'Contact',
  plural_name: 'Contacts',
  primary_name_attribute: 'full_name',
  fields: [
    ['full_name', 'Full name'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['job_title', 'Job title'],
  ].map(([name, display_name], i) => ({
    id: `01a205b1-26ca-775e-b702-7f37b36c02${10 + i}`, entity_id: '01a205b1-2596-769d-ab6b-bb1454800003', name, display_name,
    field_type: 'text', options: null, sort_order: i, is_required: name === 'full_name', is_sensitive: false,
  })),
  relationships: [],
  business_rules: [],
  allowed_actions: ['read', 'create', 'update', 'delete'],
};

type Row = Record<string, unknown> & { id: string; row_version: number };

interface QueuedOp {
  client_op_id: string;
  kind: 'create' | 'update' | 'delete';
  entity: string;
  id: string;
  base_row_version?: number;
  changed?: Record<string, unknown>;
  base_values?: Record<string, unknown>;
}

/** The server: its records, who may still see what, and what each sync did. */
class Server {
  readonly rows = new Map<string, Row>([
    [AMINA, { id: AMINA, row_version: 3, full_name: 'Amina Haddad', email: 'amina@example.test', phone: '+966500000001', job_title: 'Buyer' }],
    [OMAR, { id: OMAR, row_version: 1, full_name: 'Omar Saleh', email: 'omar@example.test', phone: '+966500000002', job_title: 'Engineer' }],
  ]);
  /** Records shared with the person; one taken away is removed from the device at the next pull. */
  readonly shared = new Set([AMINA, OMAR]);
  private readonly onDevice = new Set<string>();
  pulls = 0;
  readonly pushed: QueuedOp[] = [];

  /** Someone else's edit, on the server. */
  edit(id: string, changes: Record<string, unknown>): void {
    const row = this.rows.get(id)!;
    Object.assign(row, changes);
    row.row_version += 1;
  }

  private visible(): Row[] {
    return [...this.rows.values()].filter(r => this.shared.has(r.id));
  }

  /** B18-T7's rule: a changed field someone else changed since the base is a conflict; the rest merges. */
  private apply(op: QueuedOp) {
    const row = this.rows.get(op.id);
    if (!row || !this.shared.has(op.id)) return { client_op_id: op.client_op_id, status: 'rejected', id: op.id, code: 'forbidden', message: 'No access' };
    const changed = op.changed ?? {};
    const clashing = Object.keys(changed).filter(f => row.row_version !== op.base_row_version && row[f] !== op.base_values?.[f]);
    if (clashing.length) {
      return {
        client_op_id: op.client_op_id, status: 'conflict', id: op.id, row_version: row.row_version,
        server_values: Object.fromEntries(clashing.map(f => [f, row[f]])),
      };
    }
    Object.assign(row, changed);
    row.row_version += 1;
    return { client_op_id: op.client_op_id, status: 'applied', id: op.id, row_version: row.row_version };
  }

  handle = (call: Call) => {
    const one = new RegExp(`^/api/v1/${ENTITY}/([0-9a-f-]{36})$`).exec(call.path);
    switch (`${call.method} ${call.path}`) {
      case `GET /api/v1/schema/${ENTITY}`:
        return { body: schema };
      case 'GET /api/v1/views':
        return { body: [{ id: '01a205b1-25ba-761b-be87-269201800003', name: 'Contacts', icon: 'las la-table', is_default: true, kind: 'list', view_metadata: {}, scope: 'system', is_mine: false }] };
      case `GET /api/v1/model/entities/${ENTITY}/runtime-form`:
        return { status: 404, body: { code: 'not_found', status: 404 } };
      case `GET /api/v1/${ENTITY}/record-types`:
      case 'GET /api/v1/record-templates':
        return { body: [] };
      case 'POST /api/v1/query/execute': {
        const records = this.visible();
        return {
          body: {
            data: {
              columns: ['full_name', 'job_title'].map(name => ({
                name, display_name: name === 'full_name' ? 'Full name' : 'Job title', data_type: 'text',
                is_clickable: name === 'full_name', is_searchable: true, is_sortable: true, is_visible: true, route_template: '',
              })),
              next_cursor: null, page: 1, page_size: 50, records, total: records.length, total_estimated: false, total_pages: 1,
            },
            metadata: { can_edit_query: false, entity_logical_name: ENTITY, query_id: null, record_no: '', view_id: null, view_kind: 'list', view_metadata: {} },
          },
        };
      }
      // The phone registers itself and is not being wiped.
      case 'POST /api/v1/devices':
        return { body: { id: DEVICE } };
      case `GET /api/v1/devices/me/${DEVICE}`:
        return { body: { wipe: false } };
      case 'GET /api/v1/offline/profile':
        return { body: { bundle_version: 'b1', max_days_offline: 30, entities: [{ entity: ENTITY, state_model: null }] } };
      case 'POST /api/v1/offline/pull': {
        this.pulls += 1;
        const removals = [...this.onDevice].filter(id => !this.shared.has(id)).map(id => ({ entity: ENTITY, id }));
        for (const r of removals) this.onDevice.delete(r.id);
        const upserts = this.visible().map(record => ({ entity: ENTITY, record: { ...record } }));
        for (const u of upserts) this.onDevice.add(u.record.id);
        return { body: { upserts, removals, done: true } };
      }
      case 'POST /api/v1/offline/push': {
        const { ops } = call.body as { ops: QueuedOp[] };
        this.pushed.push(...ops);
        return { body: { results: ops.map(op => this.apply(op)) } };
      }
    }
    if (one) {
      const row = this.rows.get(one[1]!);
      if (!row || !this.shared.has(row.id)) return { status: 404, body: { code: 'not_found', status: 404 } };
      if (call.method === 'GET') {
        const { id, row_version, ...data } = row;
        return { body: { id, entity_id: schema.id, data: { ...data, id }, created_at: '2026-11-20T08:00:00Z', updated_at: '2026-11-20T08:00:00Z', row_version } };
      }
    }
    return undefined;
  };
}

/** The phone app's bridge, as far as the web code asks it: native, no plugins. */
async function asPhoneApp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (globalThis as unknown as { Capacitor: unknown }).Capacitor = { isNativePlatform: () => true, Plugins: {} };
  });
}

/** Opens `url` online and waits until the device has its records. */
async function openSynced(page: Page, server: Server, url: string): Promise<void> {
  await page.goto(url);
  await expect(syncStatus(page)).toBeVisible();
  await expect.poll(() => server.pulls).toBeGreaterThan(0);
}

/**
 * Waits until the phone keeps what the list last answered. The app does that a few seconds after its first screen, so that
 * it does not slow that one down.
 */
async function keptOnPhone(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => new Promise<number>(done => {
    const opened = indexedDB.open('attome-offline');
    opened.onsuccess = () => {
      const keys = opened.result.transaction('meta').objectStore('meta').getAllKeys();
      keys.onsuccess = () => done(keys.result.filter(key => /views|columns/.test(String(key))).length);
    };
  })), { timeout: 15_000 }).toBeGreaterThan(1);
}

/** Navigates inside the open app, as a link would: no page load, so it works offline. */
async function navigateInApp(page: Page, url: string): Promise<void> {
  await page.evaluate(to => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, url);
}

/** An open record is read until somebody presses Edit. */
async function change(page: Page, field: string, value: string): Promise<void> {
  await expect(page.getByTestId('record-title')).toHaveText('Amina Haddad');
  await page.getByTestId('entity-edit').click();
  await page.locator(`#${field}`).fill(value);
  await page.getByTestId('entity-edit-submit').click();
}

/** Only a sign while everything is sent; it counts the changes that wait. */
const syncStatus = (page: Page) => page.locator('[data-testid="sync-status"]');

test.beforeEach(async ({ page }) => {
  await asPhoneApp(page);
});

test('edit offline then sync', async ({ page, context }) => {
  const server = new Server();
  await journeyApi(page, server.handle);
  await openSynced(page, server, `/xrm/entity/${ENTITY}/form?id=${AMINA}`);

  await context.setOffline(true);
  await change(page, 'job_title', 'Head of buying');
  await expect(syncStatus(page)).toContainText('1');
  expect(server.rows.get(AMINA)!['job_title']).toBe('Buyer');

  await context.setOffline(false);
  await expect(syncStatus(page)).not.toContainText('1');
  await expect.poll(() => server.rows.get(AMINA)!['job_title']).toBe('Head of buying');
  expect(server.pushed).toEqual([
    expect.objectContaining({ kind: 'update', id: AMINA, base_row_version: 3, changed: expect.objectContaining({ job_title: 'Head of buying' }) }),
  ]);
});

test('conflict shows both values', async ({ page, context }) => {
  const server = new Server();
  await journeyApi(page, server.handle);
  await openSynced(page, server, `/xrm/entity/${ENTITY}/form?id=${AMINA}`);

  await context.setOffline(true);
  await change(page, 'job_title', 'Head of buying');
  await expect(syncStatus(page)).toContainText('1');
  // Meanwhile someone else changes the same attribute on the server.
  server.edit(AMINA, { job_title: 'Procurement director' });

  await context.setOffline(false);
  // No window opens by itself: a line on the page leads to the change that is not saved.
  await page.locator('[data-testid="offline-problems-open"]').click();
  await page.locator('[data-choose]').click();
  const dialog = page.locator('[data-testid="conflict-dialog"]');
  await expect(dialog).toBeVisible();
  const row = dialog.locator('[data-conflict-row="job_title"]');
  await expect(row).toContainText('Head of buying');
  await expect(row).toContainText('Procurement director');
  expect(server.rows.get(AMINA)!['job_title']).toBe('Procurement director');

  // Nothing is chosen for the person; keeping theirs is sent against the server's version.
  await expect(dialog.locator('[data-conflict-confirm]')).toBeDisabled();
  await row.locator('[data-conflict-pick="job_title:mine"]').check();
  await dialog.locator('[data-conflict-confirm]').click();
  await expect(page.locator('[data-testid="offline-problems"]')).toHaveCount(0);
  await expect.poll(() => server.rows.get(AMINA)!['job_title']).toBe('Head of buying');
});

test('lost access removes record', async ({ page, context }) => {
  const server = new Server();
  await journeyApi(page, server.handle);
  await openSynced(page, server, `/xrm/entity/${ENTITY}/list`);
  await expect(page.getByText('Omar Saleh')).toBeVisible();
  // The installed app has all its code on the phone; here the form's part comes with its first use.
  await navigateInApp(page, `/xrm/entity/${ENTITY}/form?id=${AMINA}`);
  await expect(page.getByTestId('record-title')).toHaveText('Amina Haddad');
  await navigateInApp(page, `/xrm/entity/${ENTITY}/list`);
  await expect(page.getByText('Omar Saleh')).toBeVisible();

  // The share is taken away on the server; the next sync tells the device.
  server.shared.delete(OMAR);
  const before = server.pulls;
  await syncStatus(page).click();
  await page.locator('[data-testid="sync-now"]').click();
  await expect.poll(() => server.pulls).toBeGreaterThan(before);
  await expect(page.locator('[data-testid="sync-now"]')).toBeEnabled();
  await page.keyboard.press('Escape');

  await keptOnPhone(page);

  // Offline, the list is the device's: Omar is gone from it, Amina stays.
  await context.setOffline(true);
  await navigateInApp(page, `/xrm/entity/${ENTITY}/form?id=${AMINA}`);
  await expect(page.getByTestId('record-title')).toHaveText('Amina Haddad');
  await navigateInApp(page, `/xrm/entity/${ENTITY}/list`);
  await expect(page.getByText('Amina Haddad')).toBeVisible();
  await expect(page.getByText('Omar Saleh')).toHaveCount(0);
});
