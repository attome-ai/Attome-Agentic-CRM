import { expect, test } from '@playwright/test';
import { ME, journeyApi } from '../helpers/journey-api';

/**
 * AC5-T5: signing in, in every project (English and Arabic, desktop and
 * phone). A wrong password is refused on the page; the right one asks for the
 * second factor, a wrong code is refused, and the right code opens the
 * dashboard with a session.
 */
const EMAIL = 'amina@example.test';
const PASSWORD = 'correct horse battery staple';
const CODE = '123456';

test.beforeEach(async ({ page }) => {
  let signedIn = false;
  await journeyApi(
    page,
    call => {
      switch (`${call.method} ${call.path}`) {
        case 'POST /api/v1/auth/oidc/discover':
          return { body: { provider: null } };
        case 'POST /api/v1/auth/login': {
          const { email, password } = call.body as { email: string; password: string };
          if (email !== EMAIL || password !== PASSWORD) {
            return { status: 401, body: { code: 'invalid_credentials', message: 'Invalid email or password', status: 401 } };
          }
          return { body: { mfa: 'required', pending_token: 'pending-1', remember_device: false, passkey: false } };
        }
        case 'POST /api/v1/auth/mfa/verify': {
          const { pending_token, code } = call.body as { pending_token: string; code: string };
          if (pending_token !== 'pending-1' || code !== CODE) {
            return { status: 401, body: { code: 'unauthorized', message: 'Invalid code', status: 401 } };
          }
          signedIn = true;
          return { body: { user_id: ME } };
        }
        default:
          return undefined;
      }
    },
    () => signedIn,
  );
});

test('a wrong password is refused on the page', async ({ page }) => {
  await page.goto('/xrm/login');
  await page.locator('#email').fill(EMAIL);
  await page.locator('#password').fill('not the password');
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('.error-msg')).toBeVisible();
  await expect(page).toHaveURL(/\/xrm\/login/);
  await expect(page.locator('#mfa-code')).toHaveCount(0);
});

test('the right password and code open the dashboard', async ({ page }) => {
  await page.goto('/xrm/login');
  await page.locator('#email').fill(EMAIL);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();

  const code = page.locator('#mfa-code');
  await expect(code).toBeVisible();
  await code.fill('000000');
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('.error-msg')).toBeVisible();
  await expect(page).toHaveURL(/\/xrm\/login/);

  await code.fill(CODE);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/xrm\/dashboard/);
});
