// feature: G12
import { expect, test } from '@playwright/test';
import { type Call, journeyApi } from '../helpers/journey-api';

/**
 * AC5-T7: a portal user signs in, accepts the terms, opens the portal's home
 * and submits one request, in chromium-en and phone-ar. The portal API
 * (`/{keyword}/api/v1/...`) is a stateful stand-in: the session starts
 * signed out, the home page's root asks for a `case` with two fields, and
 * the created record is kept so the check reads what was sent.
 */
const KEYWORD = 'acme';
const API = `/${KEYWORD}/api/v1`;
const LOGIN = 'customer@acme.test';
const PASSWORD = 'portal password 1';

interface Portal {
  signedIn: boolean;
  accepted: boolean;
  created: Record<string, unknown>[];
}

function portalApi(state: Portal) {
  const home = {
    id: '01a20b00-0000-7000-8000-000000000001',
    name: 'portal-home',
    entity_name: null,
    doc: {
      page_type: 'portal',
      name: 'portal-home',
      title_en: 'Support',
      title_ar: 'الدعم',
      root: {
        id: 'root',
        type: 'container',
        props: { create: { entity: 'case', fields: ['subject', 'priority'] } },
        children: [{ id: 'intro', type: 'text', props: { text_en: 'How can we help?', text_ar: 'كيف نساعدك؟' } }],
      },
    },
  };
  const unauthorized = { status: 401, body: { code: 'unauthorized', message: 'unauthorized', status: 401 } };
  return (call: Call) => {
    if (!call.path.startsWith(API)) return undefined;
    const path = call.path.slice(API.length);
    if (path === '/auth/login' && call.method === 'POST') {
      const { login, password } = call.body as { login: string; password: string };
      if (login !== LOGIN || password !== PASSWORD) return unauthorized;
      state.signedIn = true;
      return { body: { ok: true } };
    }
    // A guest sees the pages for everybody; this portal has none, so it asks to sign in.
    if (!state.signedIn && path === '/pages') return { body: { items: [], total: 0, page: 1, page_size: 50 } };
    // Its sign-in page also asks which providers there are; here there is only the password.
    if (!state.signedIn && path === '/auth/oidc/providers') return { body: { items: [], total: 0, page: 1, page_size: 1 } };
    if (!state.signedIn) return unauthorized;
    switch (`${call.method} ${path}`) {
      case 'GET /me':
        return { body: { id: '01a20b00-0000-7000-8000-0000000000c1', name: 'Noura Khalil', email: LOGIN, username: null, row_version: 0, profile: {} } };
      case 'GET /me/consent':
        return { body: { terms_version: '2026-11', privacy_version: '2026-11', accepted: state.accepted } };
      case 'POST /me/consent':
        state.accepted = true;
        return { body: { ok: true } };
      case 'GET /pages':
        return { body: { items: [{ name: 'portal-home', page_type: 'portal', title_en: 'Support', title_ar: 'الدعم' }], total: 1, page: 1, page_size: 50 } };
      case 'GET /pages/portal-home':
        return { body: home };
      case 'GET /metadata/case':
        return {
          body: {
            entity: 'case',
            can_create: true,
            fields: [
              { name: 'subject', label: 'Subject', field_type: 'text', required: true, writable: true, lookup_entity: null, options: null },
              { name: 'priority', label: 'Priority', field_type: 'choice', required: false, writable: true, lookup_entity: null, options: { choices: ['low', 'normal', 'urgent'] } },
            ],
          },
        };
      case 'POST /records/case':
        state.created.push(call.body as Record<string, unknown>);
        return { status: 201, body: { id: '01a20b00-0000-7000-8000-0000000000d1', row_version: 0, created_at: null, data: call.body } };
      default:
        return { body: { items: [], total: 0, page: 1, page_size: 50 } };
    }
  };
}

test('a portal user signs in, accepts the terms and submits a request', async ({ page }) => {
  const state: Portal = { signedIn: false, accepted: false, created: [] };
  await journeyApi(page, portalApi(state));

  // Signed out, the portal sends the visitor to its sign-in page.
  await page.goto(`/p/${KEYWORD}`);
  await expect(page).toHaveURL(new RegExp(`/p/${KEYWORD}/login`));
  await page.locator('#pl-login').fill(LOGIN);
  await page.locator('#pl-password').fill('wrong');
  await page.locator('[data-sign-in]').click();
  await expect(page.locator('[data-testid="portal-login"] [role="alert"]')).toBeVisible();
  expect(state.signedIn).toBe(false);
  await page.locator('#pl-password').fill(PASSWORD);
  await page.locator('[data-sign-in]').click();

  // The terms first, then the home page.
  await expect(page.locator('[data-testid="portal-consent"]')).toBeVisible();
  await page.locator('[data-testid="portal-consent"] [data-accept]').click();
  await expect.poll(() => state.accepted).toBe(true);
  await expect(page).toHaveURL(new RegExp(`/p/${KEYWORD}$`));

  // One request: a required field first, then sent.
  const form = page.locator('[data-testid="portal-create"]');
  await expect(form).toBeVisible();
  await expect(form.locator('[data-create]')).toBeDisabled();
  await page.locator('#pcf-subject').fill('The invoice for October is missing');
  await page.locator('#pcf-priority').selectOption('urgent');
  await form.locator('[data-create]').click();
  await expect(form.locator('[role="status"]')).toBeVisible();
  expect(state.created).toEqual([{ subject: 'The invoice for October is missing', priority: 'urgent' }]);
});
