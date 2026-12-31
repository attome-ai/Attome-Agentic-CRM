import { expect, test } from '@playwright/test';
import { ENTITY, seeded } from '../helpers/contact-store';

/**
 * AC5-T7: a record form at phone width scrolls only down. Run in phone-ar
 * (right to left, a Pixel 7) and chromium-en; a page wider than its window
 * is a layout defect to fix, never to skip. Not measured with `innerWidth`: a
 * phone zooms out until everything fits, so nothing would ever be too wide.
 */
async function overflow(page: import('@playwright/test').Page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    width: document.documentElement.clientWidth,
    wide: [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(el => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1 || el.getBoundingClientRect().left < -1)
      .filter(el => getComputedStyle(el).position !== 'fixed' && el.offsetParent !== null)
      .slice(0, 5)
      .map(el => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`),
  }));
}

for (const mode of ['new', 'open'] as const) {
  test(`${mode === 'new' ? 'a new' : 'an open'} record form has no horizontal scroll`, async ({ page }) => {
    const { aminaId } = await seeded(page);
    await page.goto(mode === 'new' ? `/xrm/entity/${ENTITY}/form` : `/xrm/entity/${ENTITY}/form?id=${aminaId}`);
    const fits = async () => {
      const { scrollWidth, width, wide } = await overflow(page);
      expect(scrollWidth, `wider than the window: ${wide.join(', ')}`).toBeLessThanOrEqual(width);
    };
    if (mode === 'open') {
      // First as it is read, then as it is changed.
      await expect(page.getByTestId('record-title')).toHaveText('Amina Haddad');
      await fits();
      await page.getByTestId('entity-edit').click();
      await expect(page.locator('#full_name')).toHaveValue('Amina Haddad');
    }
    await expect(page.locator('#full_name')).toBeVisible();
    await fits();
  });
}
