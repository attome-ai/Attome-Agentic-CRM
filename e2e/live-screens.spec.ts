import { type Page, expect, test } from '@playwright/test';

/**
 * The web app as a customer gets it: the built files, served by the real
 * server under its own content security policy. The other suites answer the
 * API themselves and run on the dev server, so neither the policy nor a real
 * answer reaches them. Skipped without `ATTOME_E2E_URL` and
 * `ATTOME_STORAGE_STATE` (`live.config.ts`).
 */

const LIVE = !!process.env['ATTOME_E2E_URL'] && !!process.env['ATTOME_STORAGE_STATE'];

/** Longer than anything the app puts off until after the first screen. */
const SETTLED_MS = 7_000;

/** Everything a page must not do, collected as it happens. */
async function watch(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(`script error: ${error.message}`));
  await page.exposeFunction('reportPolicyViolation', (what: string) => problems.push(`policy violation: ${what}`));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      if (event.disposition !== 'enforce') return;
      const report = (window as unknown as { reportPolicyViolation(what: string): void }).reportPolicyViolation;
      report(`${event.effectiveDirective} blocked ${event.blockedURI} on ${location.pathname}`);
    });
  });
  return problems;
}

/** The signed-in page has something to read, and it is not the sign-in page. */
async function expectContent(page: Page): Promise<void> {
  await expect(page).not.toHaveURL(/\/login/);
  await expect.poll(async () => (await page.locator('main').first().innerText()).trim().length,
    { message: `${page.url()} is empty`, timeout: 20_000 }).toBeGreaterThan(0);
}

test.describe('the web app on a real server', () => {
  test.skip(!LIVE, 'ATTOME_E2E_URL and ATTOME_STORAGE_STATE are not set: no deployment to run against');

  test('a menu link still opens its page once the app has settled', async ({ page }) => {
    const problems = await watch(page);
    await page.goto('/xrm/dashboard');
    await expectContent(page);
    await page.waitForTimeout(SETTLED_MS);
    await expectContent(page);

    const link = page.locator('a[href^="/xrm/"]:visible:not([href="/xrm/dashboard"])').first();
    const href = await link.getAttribute('href');
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${(href ?? '').split('?')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    await expectContent(page);
    expect(problems).toEqual([]);
  });

  for (const entity of ['account', 'contact', 'lead', 'opportunity', 'quote', 'work_order']) {
    test(`the ${entity} list and its new-record form open`, async ({ page }) => {
      const problems = await watch(page);
      await page.goto(`/xrm/entity/${entity}/list`);
      await expectContent(page);
      await page.goto(`/xrm/entity/${entity}/form`);
      await expect(page.locator('attome-field-input').first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('missing-form')).toHaveCount(0);
      expect(problems).toEqual([]);
    });
  }

  test('the shared inbox opens at its own address', async ({ page }) => {
    const problems = await watch(page);
    await page.goto('/xrm/service/inbox');
    await expect(page).toHaveURL(/\/xrm\/admin\/service\/inbox$/);
    await expectContent(page);
    expect(problems).toEqual([]);
  });

  test('a record saved in the default form is there when it is opened again', async ({ page }) => {
    const problems = await watch(page);
    const title = `Live check ${Date.now().toString(36)}`;
    await page.goto('/xrm/entity/work_order/form');
    await page.getByLabel(/^Title/).first().fill(title);
    await page.locator('button[type="submit"]').first().click();
    await expect(page).toHaveURL(/form\?id=[0-9a-f-]{36}/, { timeout: 20_000 });
    await page.reload();
    await expect(page.getByLabel(/^Title/).first()).toHaveValue(title, { timeout: 20_000 });
    expect(problems).toEqual([]);
  });
});
