import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService, UnsavedWork, apiErrorOf } from '@attome/base';
import { throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { RichTextEditorComponent } from '@attome/xrm/core/entity/fields';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { Block, PageDetail } from '../services/content-admin.service';
import { WebPageEditorComponent } from './web-page-editor.component';

const BLOCKS: Block[] = [
  { id: 'b1', kind: 'heading', props: { text: 'Welcome', level: 1 } },
  { id: 'b2', kind: 'rich_text', props: { html: '<p>Hello</p>' } },
  { id: 'b3', kind: 'columns', props: { columns: [{ blocks: [] }, { blocks: [] }] } },
];
const PAGE: PageDetail = {
  id: 'p1', parent_page_id: null, content_space_id: 's1', title: 'Guide', url_path: '/guide', status: 'draft', updated_at: '2026-12-20T08:00:00Z',
  blocks_draft: BLOCKS, blocks_published: null, published_at: null, audience: 'public', review_by: null, row_version: 4,
};
const QUERIES = [{ id: 'q1', name: 'Open tickets', entity_logical_name: 'service_ticket', is_active: true }, { id: 'q2', name: 'Old one', entity_logical_name: null, is_active: false }];

describe('the web page editor', () => {
  function setUp(answers: Record<string, unknown> = {}, page: Partial<PageDetail> = {}) {
    const shown = { ...PAGE, ...page };
    return adminPage('/api/v1/admin/', {
      'content/pages/p1': shown, 'content/pages/p1/related': [{ id: 'p5', title: 'Prices' }], 'content/pages/p1/seo': { settings: { title: 'A guide', noindex: false }, row_version: 4 },
      'content/pages/p1/seo/findings': [], 'content/pages/p1/stats': { views: 1200, retrievals: 3, helpfulness_up: 9, helpfulness_down: 1 },
      'content/pages': [{ id: 'p1', title: 'Guide', url_path: '/guide' }, { id: 'p5', title: 'Prices', url_path: '/prices' }, { id: 'p6', title: 'About us', url_path: '/about' }],
      'patch content/pages/p1': { ...shown, row_version: 5 }, 'patch content/pages/p1/review-by': { ...shown, row_version: 6 }, 'put content/pages/p1/seo': { settings: {}, row_version: 7 },
      'post content/pages/p1/publish': { id: 'p1', status: 'published' }, queries: QUERIES, ...answers,
    }, { providers: [{ provide: AuthService, useValue: { userId: () => 'u-9', isLoggedIn: signal(false) } }] });
  }
  const open = async () => {
    const page = await openInTest(WebPageEditorComponent, { id: 'p1' });
    const pick = (path: string) => page.press(`[data-path="${path}"]`);
    const blocks = () => (page.fixture.componentInstance as unknown as { blocks: () => Block[] }).blocks();
    const checks = () => [...page.page.querySelectorAll('[data-testid="page-checks"] [data-check]')].map(check => check.getAttribute('data-check'));
    const unfold = async (what: string) => {
      const section = page.find<HTMLDetailsElement>(`[data-more="${what}"]`);
      section.open = true;
      section.dispatchEvent(new Event('toggle'));
      await page.settle();
    };
    return { ...page, pick, blocks, checks, unfold };
  };

  it('draws the page as it is read, under its title and address', async () => {
    setUp();
    const { text, checks, page } = await open();
    expect(text('h1')).toBe('Guide');
    expect(text('[data-testid="designer-status"]')).toBe('/guide');
    expect(text('[data-path="/root/children/0"] attome-content-block-view')).toBe('Welcome');
    expect(page.querySelectorAll('.wp-columns > [data-path]').length).toBe(2);
    expect(checks()).toEqual(['emptyColumn', 'emptyColumn']);
  });

  it('adds a part where it is wanted, and cannot be saved until it says something', async () => {
    const { sent } = setUp();
    const { pick, press, type, blocks, checks, text } = await open();
    await pick('/root/children/2/children/0');
    await press('[data-add="alert"]');
    expect(checks()).toEqual(['noText', 'emptyColumn']);
    await press('[data-testid="designer-save"]');
    expect(text('.notice[data-tone="danger"]')).toBe('webPages.fixFirst');
    expect(sent).toEqual([]);
    await type('[data-prop="message"]', 'We are closed on Friday');
    expect(blocks()[2].props['columns']).toEqual([{ blocks: [expect.objectContaining({ kind: 'alert', props: { message: 'We are closed on Friday', variant: 'info' } })] }, { blocks: [] }]);
    await press('[data-testid="designer-save"]');
    expect(sent.map(([verb, path]) => `${verb} ${path}`)).toEqual(['patch content/pages/p1']);
    expect(text('.notice[data-tone="good"]')).toBe('webPages.saved');
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('names the first heading after the page', async () => {
    setUp({}, { blocks_draft: [] });
    const { press, blocks, checks } = await open();
    expect(checks()).toEqual(['nothing']);
    await press('[data-add="heading"]');
    await press('[data-add="heading"]');
    expect(blocks().map(({ props }) => props)).toEqual([{ text: 'Guide', level: 1 }, { text: '', level: 2 }]);
  });

  // regression: each part of the page had a save button of its own, and a stale version number after another one was used.
  it('sends only what changed, each with the version the one before it made', async () => {
    const { sent } = setUp();
    const { type, press, unfold, choose, text } = await open();
    await type('[data-page="title"]', 'The guide');
    await type('[data-page="review"]', '2027-01-31', 'change');
    await unfold('search');
    await type('[data-search="description"]', 'How it works');
    await unfold('related');
    await choose('page-relate', 'p6');
    await press('[data-testid="designer-save"]');
    expect(sent).toEqual([
      ['patch', 'content/pages/p1', { title: 'The guide', url_path: '/guide', blocks: BLOCKS }, 4],
      ['patch', 'content/pages/p1/review-by', { review_by: '2027-01-31' }, 5],
      ['put', 'content/pages/p1/seo', { title: 'A guide', noindex: false, description: 'How it works' }, { ifMatch: 6 }],
      ['put', 'content/pages/p1/related', { related_page_ids: ['p5', 'p6'] }],
    ]);
    expect(text('.notice[data-tone="good"]')).toBe('webPages.saved');
    // The next save carries the version of the last one, and nothing that is already there.
    sent.length = 0;
    await type('[data-page="address"]', '/start');
    await press('[data-testid="designer-save"]');
    expect(sent).toEqual([['patch', 'content/pages/p1', { title: 'The guide', url_path: '/start', blocks: BLOCKS }, 7]]);
  });

  // negative: the second of two saves fails; the first is not sent again.
  it('goes on where a failed save stopped', async () => {
    const { sent, all } = setUp({ 'patch content/pages/p1/review-by': throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'x' }, null)) });
    const { type, press, text } = await open();
    await type('[data-page="title"]', 'The guide');
    await type('[data-page="review"]', '2027-01-31', 'change');
    await press('[data-testid="designer-save"]');
    expect(text('.notice[data-tone="danger"]')).toBe('canvas.conflict');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    all['patch content/pages/p1/review-by'] = { ...PAGE, row_version: 6 };
    sent.length = 0;
    await press('[data-testid="designer-save"]');
    expect(sent.map(([, path]) => path)).toEqual(['content/pages/p1/review-by']);
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('says when another page has the address', async () => {
    setUp({ 'patch content/pages/p1': throwError(() => apiErrorOf(409, { error: 'conflict', message: 'a page with this url_path already exists' }, null)) });
    const { type, press, text } = await open();
    await type('[data-page="address"]', '/prices');
    await press('[data-testid="designer-save"]');
    expect(text('.notice[data-tone="danger"]')).toBe('webPages.addressTaken');
  });

  it('writes formatted text through the editor, and undoing brings it back', async () => {
    setUp();
    const { pick, press, part, blocks, settle } = await open();
    await pick('/root/children/1');
    const surface = document.querySelector<HTMLElement>('.rte-surface')!;
    expect(surface.innerHTML).toBe('<p>Hello</p>');
    surface.innerHTML = '<p>Hello <strong>you</strong></p>';
    part(RichTextEditorComponent).sync();
    await settle();
    expect(blocks()[1].props['html']).toBe('<p>Hello <strong>you</strong></p>');
    await press('[data-testid="canvas-undo"]');
    expect(blocks()[1].props['html']).toBe('<p>Hello</p>');
    expect(surface.innerHTML).toBe('<p>Hello</p>');
  });

  // regression: a table asked for the id of its query.
  it('shows the records of a query chosen by name', async () => {
    setUp();
    const { pick, press, choose, blocks, page } = await open();
    await pick('/root/children/1');
    await press('[data-add="data_table"]');
    await press('[data-testid="page-query"]');
    expect([...document.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value'))).toEqual(['q1']);
    await choose('page-query', 'q1');
    expect(blocks()[2].props).toEqual({ query_id: 'q1', page_size: 10 });
    expect(page.querySelector('[data-prop="page_size"]')).not.toBeNull();
  });

  it('forgets the fields of a form when it is about something else', async () => {
    setUp({}, { blocks_draft: [{ id: 'f1', kind: 'form', props: { entity: 'account', fields: ['name'], submit_label: '' } }] });
    const { pick, choose, blocks, checks } = await open();
    await pick('/root/children/0');
    await choose('page-type', 'lead');
    expect(blocks()[0].props).toEqual({ entity: 'lead', fields: [], submit_label: '' });
    expect(checks()).toEqual(['noFields']);
  });

  it('publishes what is on the screen, and shows since when visitors see something else', async () => {
    const published = { ...PAGE, status: 'published', published_at: '2026-12-03T09:00:00Z', blocks_published: BLOCKS, row_version: 9 };
    const { sent, all } = setUp({ 'patch content/pages/p1': { ...published, row_version: 5 } }, published);
    const { type, press, text, has, page } = await open();
    expect(has('[data-testid="page-behind"]')).toBe(false);
    await type('[data-page="title"]', 'The guide');
    expect(text('[data-testid="page-behind"]')).toContain('webPages.behind 3 Dec 2026');
    all['content/pages/p1'] = { ...published, title: 'The guide', row_version: 10 };
    await press('[data-testid="designer-publish"]');
    expect(sent.map(([verb, path]) => `${verb} ${path}`)).toEqual(['patch content/pages/p1', 'post content/pages/p1/publish']);
    expect(text('.notice[data-tone="good"]')).toBe('webPages.published');
    expect(has('[data-testid="page-behind"]')).toBe(false);
    expect(page.querySelector('[data-act="open"]')?.getAttribute('href')).toBe(`${location.origin}/guide`);
  });

  it('says when somebody has to approve it first', async () => {
    setUp({ 'post content/pages/p1/publish': { id: 'p1', status: 'pending_approval' } });
    const { press, text } = await open();
    await press('[data-testid="designer-publish"]');
    expect(text('.notice[data-tone="good"]')).toBe('webPages.sentForApproval');
  });

  it('checks the page as it was saved, and leads to what it found', async () => {
    const { all, sent } = setUp({ 'post content/pages/p1/seo/audit': { score: 85 } });
    const { unfold, press, text, type, find } = await open();
    await unfold('search');
    all['content/pages/p1/seo/findings'] = [{ id: 'f1', rule: 'heading_order', severity: 'warning', block_ref: 'b1' }, { id: 'f2', rule: 'thin_content', severity: 'warning', block_ref: null }];
    await press('[data-check-page]');
    expect(sent).toEqual([['post', 'content/pages/p1/seo/audit', {}]]);
    expect(text('[data-testid="page-score"]')).toBe('webPages.search.score 85');
    expect(text('[data-testid="page-findings"]')).toContain('webPages.finding.thin_content');
    await type('[data-search="title"]', 'A longer title');
    expect(find<HTMLButtonElement>('[data-check-page]').disabled).toBe(true);
    await press('[data-testid="page-findings"] button');
    expect(find<HTMLInputElement>('[data-prop="text"]').value).toBe('Welcome');
  });

  it('counts how it is read once somebody asks', async () => {
    const { asked } = setUp();
    const { unfold, text } = await open();
    expect(asked.map(([path]) => path)).not.toContain('content/pages/p1/stats');
    await unfold('stats');
    expect(text('[data-testid="page-stats"]')).toContain('webPages.stats.views1,200');
  });

  it('is kept as a template that new pages of the site can start from', async () => {
    const { sent } = setUp({ 'post content/templates': { id: 't9' }, 'content/spaces/s1/templates': ['t1'] });
    const { press, type, submit, text } = await open();
    await press('[data-testid="page-menu"]');
    await press('[data-act="template"]');
    await type('[data-template-field="name"]', 'Guide page');
    await submit('#save-template');
    expect(sent).toEqual([['post', 'content/templates', { name: 'Guide page', description: null, blocks: BLOCKS }], ['put', 'content/spaces/s1/templates', { template_ids: ['t1', 't9'] }]]);
    expect(text('.notice[data-tone="good"]')).toBe('webPages.templateSaved Guide page');
  });

  it('is deleted after a question, and leaves nothing to save', async () => {
    const { sent, confirm } = setUp();
    const { press, type, goTo } = await open();
    await type('[data-page="title"]', 'The guide');
    await press('[data-testid="page-menu"]');
    await press('[data-act="delete"]');
    expect(confirm.mock.lastCall?.[0]).toMatchObject({ title: 'webPages.deleteAsk Guide', message: 'webPages.deleteDraft' });
    expect(sent).toEqual([['delete', 'content/pages/p1']]);
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
    expect(goTo).toHaveBeenLastCalledWith('/xrm/admin/content/pages?space=s1');
  });

  // negative: a page that is not there, and one only signed-in people may read.
  it('says so when the page is gone', async () => {
    const { all } = setUp();
    delete all['content/pages/p1'];
    const { text } = await open();
    expect(text('base-message')).toContain('webPages.goneText');
  });

  it('says that a page for signed-in people does not show in the app', async () => {
    setUp({}, { audience: 'internal' });
    const { has } = await open();
    expect(has('[data-testid="page-internal"]')).toBe(true);
  });
});
