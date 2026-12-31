import { expect, type Page, type Route } from '@playwright/test';
import { type Filling, answerOf } from './api-shapes';

/**
 * A signed-in session with no backend: every `/api` request is answered here,
 * so a spec can reach a page behind sign-in. A route a spec does not name gets
 * an answer of its own shape with nothing in it (`api-shapes.ts`), which the
 * screens treat as nothing to show. What this proves is the browser side only:
 * it says nothing about the server.
 */
export type MockRoutes = Record<string, unknown>;

/** The page has said what it has to say: nothing on it still loads, and the top bar has its tools, which come last. */
export async function settled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  if (await page.locator('xrm-shell').count()) await expect(page.getByTestId('profile-menu')).toBeVisible();
  await expect.soft(page.getByTestId('message-loading').filter({ visible: true }), 'still loading').toHaveCount(0);
}

/** The signed-in person. */
export const ME = '00000000-0000-7000-8000-000000000001';

/** What a route gives whose shape the API document does not say. */
export const EMPTY = { items: [], total: 0, page: 1, page_size: 50 };

const entry = (name: string, route: string, child: unknown[] = []) => ({ id: name, name, route, icon: 'las la-star', color: '', child });

/** A small menu: the working day, two areas and Administration. */
const MENU = [
  entry('Home', '/xrm/dashboard'),
  entry('Sales', '', [entry('Opportunities', '/xrm/entity/opportunity/list'), entry('Accounts', '/xrm/entity/account/list')]),
  entry('Service', '', [entry('Tickets', '/xrm/entity/service_ticket/list')]),
  entry('Administration', '/xrm/admin/console', [
    entry('People and access', '', [entry('Users', '/xrm/entity/user_account/list'), entry('Roles', '/xrm/entity/role/list')]),
    entry('System', '', [entry('System settings', '/xrm/admin/settings')]),
  ]),
];

/**
 * What the shell itself asks on every page, in its real shapes (the menu and
 * the apps are arrays, the person is a record): a template that throws halfway
 * leaves the rest of the screen blank, which would be told as a fault of that
 * screen. The person is an administrator, so a page shows every button it has.
 */
export const SHELL: MockRoutes = {
  '/api/v1/admin/security/whoami': { is_admin: true, privileges: [], role_ids: [] },
  '/api/v1/sidebar/get': MENU,
  '/api/v1/apps': [],
  [`/api/v1/user_account/${ME}`]: { id: ME, row_version: 1, data: { id: ME, timezone: null } },
  '/api/v1/system/status': { read_only: false, degraded: [] },
  '/api/v1/ops/status/banner': null,
  '/api/v1/auth/oidc/providers': [],
  '/api/v1/views': [],
  '/api/v1/currencies': [],
  '/api/v1/names': { names: [], types: {} },
  '/api/v1/i18n/overrides': { texts: {} },
  '/api/v1/branding/public': EMPTY,
  '/api/v1/branding/me': EMPTY,
  '/api/v1/settings/me': EMPTY,
  '/api/v1/me/favourites': EMPTY,
  '/api/v1/me/recent': EMPTY,
  '/api/v1/model/tours': EMPTY,
  '/api/v1/notification/poll': EMPTY,
  '/api/v1/voice/softphone': EMPTY,
  '/api/v1/live': EMPTY,
};

export function headers(route: Route): Record<string, string> {
  return {
    'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  };
}

/**
 * Answers every request of a page. What neither the shell nor `routes` names
 * is answered with nothing in it, with one entry in every list, or with a
 * server fault (`rest: 'fails'`); the paths that failed are collected in the
 * list this returns.
 */
export async function mockApi(page: Page, routes: MockRoutes = {}, { rest = 'empty' }: { rest?: Filling | 'fails' } = {}): Promise<string[]> {
  const failed: string[] = [];
  const answers: MockRoutes = {
    '/api/v1/auth/session': { user_id: ME, email: 'e2e@example.test', idle_secs: 3600 },
    ...SHELL,
    ...routes,
  };
  await page.route(/\/api\//, async route => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: headers(route) });
      return;
    }
    const path = new URL(route.request().url()).pathname;
    if (rest === 'fails' && !(path in answers)) {
      failed.push(path);
      await route.fulfill({
        status: 500,
        headers: headers(route),
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal', message: 'The server could not answer.' } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: headers(route),
      contentType: 'application/json',
      body: JSON.stringify(path in answers ? answers[path] : answerOf(route.request().method(), path, rest === 'one' ? 'one' : 'empty') ?? EMPTY),
    });
  });
  return failed;
}
