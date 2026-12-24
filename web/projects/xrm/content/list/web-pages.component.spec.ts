import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { ContentSpace, PageSummary } from '../services/content-admin.service';
import { WebPagesComponent } from './web-pages.component';

const at = (id: string, title: string, url_path: string, more: Partial<PageSummary> = {}): PageSummary => ({
  id, title, url_path, parent_page_id: null, content_space_id: 's1', status: 'draft', updated_at: '2026-12-20T08:00:00Z', ...more,
});
const PAGES = [
  at('p1', 'Guide', '/guide', { status: 'published' }), at('p2', 'First steps', '/guide/first-steps', { parent_page_id: 'p1' }), at('p3', 'About us', '/about'),
];
const site = (id: string, name: string, more: Partial<ContentSpace> = {}): ContentSpace => ({
  id, name, description: null, require_approval: false, kind: 'standard', domain: null, row_version: 4, ...more,
});

describe('web pages', () => {
  const setUp = (answers: Record<string, unknown> = {}, refuse?: string) => adminPage('/api/v1/admin/content/', {
    spaces: [site('s1', 'Website'), site('s2', 'Help')], pages: PAGES, templates: [{ id: 't1', name: 'News', description: 'One story' }, { id: 't2', name: 'Offer', description: null }],
    'spaces/s1/templates': ['t1'], 'spaces/s2/templates': [], 'post pages': { id: 'p9' }, ...answers,
  }, { refuse });
  const open = (space?: string) => openInTest(WebPagesComponent, { space });
  /** Opens the menu of a page and presses one entry of it. */
  const act = async (page: Awaited<ReturnType<typeof open>>, row: number, what: string) => {
    const at = `[data-testid="web-pages"] tbody tr:nth-child(${row})`;
    await page.press(`${at} base-menu button`);
    await page.press(`${at} [data-act="${what}"]`);
  };

  it('stand as they belong together, each leading to its editor', async () => {
    const { asked } = setUp();
    const page = await open('s1');
    expect(asked).toContainEqual(['pages', { content_space_id: 's1', whole: 'true' }]);
    expect(page.rows('web-pages').map(row => row.split('/')[0])).toEqual(['About us', 'Guide', 'First steps']);
    expect(page.find('[data-testid="web-pages"] tbody tr:nth-child(3) a').getAttribute('href')).toBe('/xrm/admin/content/pages/p2');
  });

  it('shows the first site by name, and another one at its own address', async () => {
    const { asked } = setUp();
    const page = await open();
    expect(asked).toContainEqual(['pages', { content_space_id: 's2', whole: 'true' }]);
    await page.type('[data-testid="space"]', 's1', 'change');
    expect(page.navigate).toHaveBeenLastCalledWith(['/xrm/admin/content/pages'], { queryParams: { space: 's1' } });
  });

  it('makes a page below another, with an address that follows its title', async () => {
    const { sent } = setUp();
    const page = await open('s1');
    await act(page, 2, 'add');
    await page.type('[data-page="title"]', 'Second Steps');
    expect(page.find<HTMLInputElement>('[data-page="address"]').value).toBe('/guide/second-steps');
    // Only what the site offers.
    expect([...page.page.querySelectorAll('[data-page="template"] option')].map(option => option.getAttribute('value'))).toEqual(['', 't1']);
    await page.type('[data-page="template"]', 't1', 'change');
    await page.submit('#new-page');
    expect(sent).toEqual([['post', 'pages', { content_space_id: 's1', title: 'Second Steps', url_path: '/guide/second-steps', parent_page_id: 'p1', template_id: 't1' }]]);
    expect(page.navigate).toHaveBeenLastCalledWith(['/xrm/admin/content/pages', 'p9']);
  });

  // negative: an address that leads elsewhere, and one that is taken.
  it('says what is wrong with an address', async () => {
    const { sent } = setUp({}, 'pages');
    const page = await open('s1');
    await page.press('[data-new-page]');
    await page.type('[data-page="title"]', 'News');
    await page.type('[data-page="address"]', '/portal/news');
    expect(page.text('.field-error')).toBe('webPages.check.takenAddress');
    await page.submit('#new-page');
    expect(sent).toEqual([]);
    await page.type('[data-page="address"]', '/about');
    await page.submit('#new-page');
    expect(page.text('[data-testid="new-page"] [data-failed]')).toBe('webPages.addressTaken');
  });

  // regression: moving a page asked for the id of its new parent.
  it('moves a page below another one by name, never below itself', async () => {
    const { sent } = setUp();
    const page = await open('s1');
    await act(page, 2, 'move');
    await page.press('[data-testid="move-below"]');
    expect([...document.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value'))).toEqual(['p3']);
    await page.press('[role="option"][data-value="p3"]');
    await page.submit('#move-page');
    expect(sent).toEqual([['post', 'pages/p1/move', { parent_page_id: 'p3' }]]);
    expect(page.text('[data-done]')).toBe('webPages.moved Guide');
  });

  it('deletes a page only after a question that says what becomes of the others', async () => {
    const { sent, confirm } = setUp();
    confirm.mockResolvedValueOnce(false);
    const page = await open('s1');
    await act(page, 2, 'delete');
    expect(confirm.mock.lastCall?.[0]).toMatchObject({ title: 'webPages.deleteAsk Guide', message: 'webPages.deleteOnline webPages.deleteHolds' });
    expect(sent).toEqual([]);
    await act(page, 1, 'delete');
    expect(confirm.mock.lastCall?.[0]).toMatchObject({ message: 'webPages.deleteDraft' });
    expect(sent).toEqual([['delete', 'pages/p3']]);
    expect(page.text('[data-done]')).toBe('webPages.deleted About us');
  });

  // regression: the first site could not be made: the link to it led nowhere.
  it('starts with the first site', async () => {
    const { sent } = setUp({ spaces: [], 'post spaces': site('s9', 'Shop') });
    const page = await open();
    await page.press('[data-space="new"]');
    await page.type('[data-space-field="name"]', 'Shop');
    await page.type('input[value="marketing"]', 'marketing', 'change');
    await page.submit('#space-form');
    expect(sent).toEqual([['post', 'spaces', { name: 'Shop', description: null, require_approval: false, kind: 'marketing' }]]);
    expect(page.navigate).toHaveBeenLastCalledWith(['/xrm/admin/content/pages'], { queryParams: { space: 's9' } });
  });

  it('changes a site and what its new pages can start from', async () => {
    const { sent } = setUp({ 'patch spaces/s1': site('s1', 'Main site') });
    const page = await open('s1');
    await page.press('[data-testid="space-menu"]');
    await page.press('[data-space="settings"]');
    await page.type('[data-space-field="name"]', 'Main site');
    await page.type('[data-template="t2"] input', '', 'change');
    await page.submit('#space-form');
    expect(sent.map(([verb, path, body]) => [verb, path, body])).toEqual([
      ['patch', 'spaces/s1', { name: 'Main site', description: '', require_approval: false }], ['put', 'spaces/s1/templates', { template_ids: ['t1', 't2'] }],
    ]);
    expect(page.text('[data-done]')).toBe('webPages.spaceSaved Main site');
  });

  // negative: its pages would stay online without being in any list.
  it('keeps a site that still has pages', async () => {
    const { sent, all, confirm } = setUp();
    const page = await open('s1');
    const remove = async () => { await page.press('[data-testid="space-menu"]'); await page.press('[data-space="delete"]'); };
    await remove();
    expect(page.text('[data-failed]')).toBe('webPages.spaceInUse Website');
    expect(confirm).not.toHaveBeenCalled();
    all['pages'] = [];
    await page.give({ space: 's2' });
    await remove();
    expect(sent).toEqual([['delete', 'spaces/s2']]);
  });
});
