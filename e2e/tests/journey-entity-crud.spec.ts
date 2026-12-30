import { expect, test } from '@playwright/test';
import { ENTITY, seeded } from '../helpers/contact-store';

/**
 * AC5-T5: create, edit and delete a record through the generic list and the
 * contact form, in every project (English and Arabic, desktop and phone). The
 * API is an in-memory store (`helpers/journey-api.ts`): the journey proves
 * what the screens send and show, with the wire shapes the server answers.
 */

test('a contact is created, edited and deleted from its form', async ({ page }) => {
  const { store, aminaId } = await seeded(page);

  // The list shows what the store holds.
  await page.goto(`/xrm/entity/${ENTITY}/list`);
  await expect(page.getByText('Amina Haddad')).toBeVisible();

  // Create: a required field left empty is not sent; filled, it is.
  await page.goto(`/xrm/entity/${ENTITY}/form`);
  const submit = page.getByTestId('entity-edit-submit');
  await expect(submit).toBeVisible();
  await expect(page.getByTestId('record-more')).toHaveCount(0);
  await page.locator('#email').fill('omar@example.test');
  await submit.click();
  await expect(page.locator('#full_name')).toBeVisible();
  expect(store.writes).toEqual([]);
  await page.locator('#full_name').fill('Omar Saleh');
  await page.locator('#job_title').fill('Engineer');
  await submit.click();
  await expect.poll(() => store.writes).toEqual(['create Omar Saleh']);
  const omar = [...store.rows.values()].find(r => r.data['full_name'] === 'Omar Saleh');
  expect(omar?.data).toMatchObject({ email: 'omar@example.test', job_title: 'Engineer' });

  // Edit: an open record is read until somebody presses Edit; the change goes out with the row version.
  await page.goto(`/xrm/entity/${ENTITY}/form?id=${aminaId}`);
  await expect(page.getByTestId('record-title')).toHaveText('Amina Haddad');
  await expect(submit).toHaveCount(0);
  await page.getByTestId('entity-edit').click();
  await expect(page.locator('#full_name')).toHaveValue('Amina Haddad');
  await page.locator('#job_title').fill('Head of buying');
  await submit.click();
  await expect.poll(() => store.writes).toEqual(['create Omar Saleh', 'update Amina Haddad']);
  expect(store.rows.get(aminaId)?.data['job_title']).toBe('Head of buying');
  expect(store.ifMatch).toEqual(['"0"']);

  // Saved, the record is read again.
  await expect(page.getByTestId('record-saved')).toBeVisible();
  await expect(submit).toHaveCount(0);

  // Delete from the record's menu: confirm, it goes to the bin, and the list no longer shows it.
  await page.goto(`/xrm/entity/${ENTITY}/form?id=${omar!.id}`);
  await expect(page.getByTestId('record-title')).toHaveText('Omar Saleh');
  await page.getByTestId('record-more').click();
  await page.getByTestId('entity-delete').click();
  await page.locator('.attome-dialog-card .btn-danger-fill').click();
  await expect.poll(() => store.writes.at(-1)).toBe('delete Omar Saleh');
  await expect(page).toHaveURL(new RegExp(`/xrm/entity/${ENTITY}/list`));
  await expect(page.getByText('Amina Haddad')).toBeVisible();
  await expect(page.getByText('Omar Saleh')).toHaveCount(0);
});

test('chosen contacts are deleted from the list, and brought back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a phone list has no selection; its delete is on the record');
  const { store, aminaId } = await seeded(page);
  await page.goto(`/xrm/entity/${ENTITY}/list`);
  const row = page.locator(`tr[data-record-id="${aminaId}"]`);
  await expect(row).toContainText('Amina Haddad');
  await row.locator('input[type="checkbox"]').check();
  await page.getByTestId('delete-chosen').click();
  await page.locator('.attome-dialog-card .btn-danger-fill').click();
  await expect.poll(() => store.writes).toEqual(['delete Amina Haddad']);
  // The list reloads after the delete; under a full parallel run that can take a while.
  await expect(row).toHaveCount(0, { timeout: 15_000 });

  // A delete is offered back for a moment.
  await page.getByTestId('undo-delete').getByRole('button').first().click();
  await expect.poll(() => store.writes).toEqual(['delete Amina Haddad', 'restore Amina Haddad']);
  await expect(row).toContainText('Amina Haddad', { timeout: 15_000 });
});
