import { expect, test } from '@playwright/test';
import { ENTITY, seeded } from '../helpers/contact-store';

/**
 * AC5-T7: a record form at phone width scrolls only down. Run in phone-ar
 * (right to left, a Pixel 7) and chromium-en; a page wider than its window
 * is a layout defect to fix, never to skip.
 */
async function overflow(page: import('@playwright/test').Page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    wide: [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(el => el.getBoundingClientRect().right > window.innerWidth + 1 || el.getBoundingClientRect().left < -1)
      .filter(el => getComputedStyle(el).position !== 'fixed' && el.offsetParent !== null)
      .slice(0, 5)
      .map(el => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`),
  }));
}

for (const mode of ['new', 'open'] as const) {
  test(`${mode === 'new' ? 'a new' : 'an open'} record form has no horizontal scroll`, async ({ page }) => {
    const { aminaId } = await seeded(page);
    await page.goto(mode === 'new' ? `/xrm/entity/${ENTITY}/form` : `/xrm/entity/${ENTITY}/form?id=${aminaId}`);
    await expect(page.locator('#full_name')).toBeVisible();
    if (mode === 'open') await expect(page.locator('#full_name')).toHaveValue('Amina Haddad');
    const { scrollWidth, innerWidth, wide } = await overflow(page);
    expect(scrollWidth, `wider than the window: ${wide.join(', ')}`).toBeLessThanOrEqual(innerWidth);
  });
}
