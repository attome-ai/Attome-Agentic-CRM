import { type Page, expect, test } from '@playwright/test';
import { en } from '../../web/projects/base/src/lib/i18n/en.catalog';
import { xrmEnFirst } from '../../web/projects/xrm/core/i18n-en/first/en.first.catalog';
import { xrmEnRest } from '../../web/projects/xrm/core/i18n-en/rest/en.rest.catalog';
import { hostEn } from '../../web/src/app/i18n/en.catalog';
import { mockApi } from '../helpers/mock-api';
import { SAMPLE } from '../helpers/samples';
import { xrmStaticRoutes } from '../helpers/xrm-routes';

/**
 * What holds for every built-in page, whoever adds one: it is built like the
 * others, it speaks in words, and it says so when it could not load anything.
 * The pages come from the route tree itself (`helpers/xrm-routes.ts`).
 */

const NAMESPACES = new Set([...Object.keys(en), ...Object.keys(xrmEnFirst), ...Object.keys(xrmEnRest), ...Object.keys(hostEn)]);

/** What a reader must never see: the key of a text in place of the text, and values nobody wrote. */
function codesIn(text: string): string[] {
  const keys = [...text.matchAll(/(?<![\w./-])([a-zA-Z][\w-]*)(?:\.[\w-]+)+(?![\w/])/g)].filter(m => NAMESPACES.has(m[1])).map(m => m[0]);
  return [...keys, ...(text.match(/\[object Object\]|\bundefined\b|\bNaN\b/g) ?? [])];
}

/** What the frame of the app asks for in Administration; a page may ask for it as well. */
const FRAME = ['/api/v1/admin/setup/region', '/api/v1/admin/changesets', '/api/v1/admin/workspaces'];
/** They work without what they ask for: a role is made by a page of its own, not by the form of its record type. */
const WORK_WITHOUT = ['/xrm/entity/role/form'];
/** What looks like an empty message there is a question ("Choose a record type"), and no answer. */
const BEGIN_WITH_A_QUESTION = ['/xrm/admin/metadata-layers', '/xrm/admin/security/record-shares', '/xrm/search'];

/** The page has said what it has to say: nothing on it still loads. */
async function settled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await expect.soft(page.getByTestId('message-loading').filter({ visible: true }), 'still loading').toHaveCount(0);
}

for (const route of xrmStaticRoutes()) {
  test(`${route} is built like every other page`, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', error => problems.push(error.message));
    const sample = SAMPLE[route];
    await mockApi(page, sample?.api);
    await page.goto(sample?.path ?? route);
    await settled(page);
    expect.soft(problems, 'script errors').toEqual([]);
    expect.soft(codesIn(await page.locator('body').innerText()), 'codes instead of words').toEqual([]);
    await expect.soft(page.locator('main h1').filter({ visible: true }), 'one title').toHaveCount(1);
    expect.soft(await page.locator('main :is(button, a).btn-primary').filter({ visible: true }).count(), 'main buttons').toBeLessThanOrEqual(1);
    const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.xrm-main')]
      .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => `${e.tagName} ${e.scrollWidth} > ${e.clientWidth}`));
    expect.soft(wide, 'sideways scrolling').toEqual([]);
  });

  test(`${route} says so when nothing can be loaded`, async ({ page }) => {
    const failed = await mockApi(page, {}, { rest: 'fails' });
    await page.goto(SAMPLE[route]?.path ?? route);
    await settled(page);
    test.skip(WORK_WITHOUT.includes(route) || failed.every(path => FRAME.includes(path)), 'it needs nothing from the server');
    if (!BEGIN_WITH_A_QUESTION.includes(route)) {
      await expect.soft(page.locator('main .message[data-kind="empty"]').filter({ visible: true }), `"nothing here" after ${failed.join(', ')}`).toHaveCount(0);
    }
    const said = page.locator('main').locator('[data-kind="error"], [role="alert"], .notice[data-tone="danger"], .error-msg, .field-error').filter({ visible: true });
    expect.soft(await said.count(), `says nothing after ${failed.join(', ')}`).toBeGreaterThan(0);
  });
}
