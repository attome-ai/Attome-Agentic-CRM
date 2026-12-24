import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiErrorOf } from '@attome/base';

import { openInTest } from '../testing/page';
import { pageProviders } from '../testing/page-providers';
import { CrawledSiteComponent } from './site.component';
import { CrawledSitesComponent } from './sites.component';
import type { Site, SitePage } from './sites.service';

const SITE: Site = {
  id: 's1', url: 'https://docs.example.com/', status: 'completed', last_error: null, last_crawled_at: '2026-12-20T08:00:00Z', max_depth: 3, pages_found: 3, pages_imported: 1,
  to_review: 0, include_patterns: '', exclude_patterns: '/cart/*', languages: [], import_mode: 'review', watch_only: false, schedule: 'daily', sitemap_url: null, allow_host: '',
  credential_ref: null, acts_as: 'u-1', row_version: 4,
};
const PAGE: SitePage = {
  id: 'p1', url_path: '/hours', title: 'Opening hours', size_bytes: 900, status: 'crawled', fault: null, has_text: true, file_status: null, missing_count: 0, alias_of: null,
  imported_data_item_ref: null, item_state: null, language: 'en',
};
const PAGES: SitePage[] = [
  PAGE,
  { ...PAGE, id: 'p2', url_path: '/terms', title: 'Terms', imported_data_item_ref: 'k2', item_state: null },
  { ...PAGE, id: 'p3', url_path: '/old', title: null, status: 'failed', fault: 'timeout', has_text: false },
];

/** A stand-in for the server, which keeps what it is sent. */
function server(site: Partial<Site> = {}, { enabled = true, pages = PAGES }: { enabled?: boolean; pages?: SitePage[] } = {}) {
  let now: Site = { ...SITE, ...site };
  const api = {
    get: vi.fn((path: string) => {
      if (path === '/api/v1/webcrawl/status') return of({ enabled, max_pages: 500, max_depth: 6 });
      if (path === '/api/v1/webcrawl/targets/s1') return of(now);
      if (path === '/api/v1/webcrawl/targets/s1/pages') return of(pages);
      if (path === '/api/v1/webcrawl/targets/s1/runs') return of({ items: [{ id: 'r1', started_at: '2026-12-20T08:00:00Z', finished_at: '2026-12-20T08:00:20Z', status: 'completed', pages_found: 3, items_imported: 1, items_updated: 0, items_flagged: 0, error: 'page_limit:500' }], total: 1 });
      const text = /\/targets\/s1\/pages\/(\w+)$/.exec(path)?.[1];
      if (text) return of({ id: text, url_path: '/terms', title: 'Terms', language: 'en', text: 'Terms v2', cut: false, item: { id: 'k2', title: 'Our terms', added: ['Terms v2'], removed: ['Terms v1'] } });
      return throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null));
    }),
    getAllPages: vi.fn((path: string) => of(path.endsWith('/changes') ? [{ page_id: 'p2', url_path: '/terms', item_id: 'k2', title: 'Our terms', changed_at: '2026-12-19T08:00:00Z' }] : path.includes('integration_system') ? [{ name: 'Intranet' }] : [now])),
    post: vi.fn((path: string, _body?: unknown) => (path.endsWith('/import') ? of({ imported_count: 1, updated_count: 1, aliased_count: 0 }) : path.includes('/actions/') ? of({ result: { include_patterns: '/docs/*', exclude_patterns: '' } }) : of(now))),
    patch: vi.fn((_path: string, body: Partial<Site>) => { now = { ...now, ...body, row_version: now.row_version + 1 }; return of(now); }),
    delete: vi.fn(() => of(undefined)),
  };
  return api;
}

function setUp(api: ReturnType<typeof server>, holds: string[] = ['admin.integrations', 'knowledge_data_item.create']) {
  const confirm = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]), ...pageProviders(api),
      { provide: DialogService, useValue: { confirm } },
      { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => holds.includes(key) } },
    ],
  });
  return { confirm };
}

describe('the list of crawled sites', () => {
  afterEach(() => vi.useRealTimers());

  it('says of each site how its pages come in, how the last crawl went and what waits', async () => {
    const api = server({ last_error: 'page_limit:500', to_review: 2 });
    setUp(api);
    const page = await openInTest(CrawledSitesComponent, {});
    const row = page.rows('sites')[0];
    expect(row).toContain('docs.example.com');
    expect(row).toContain('webcrawl.way.choose');
    expect(row).toContain('webcrawl.often.daily');
    expect(row).toContain('webcrawl.fault.page_limit 500');
    expect(page.find('a[href="/xrm/admin/webcrawl/sites/s1?tab=review"]')?.textContent).toContain('2');
    await page.press('[data-read="s1"]');
    expect(api.post).toHaveBeenCalledWith('/api/v1/webcrawl/targets/s1/recrawl');
  });

  it('adds a site, also one on the own network', async () => {
    const api = server();
    setUp(api);
    const page = await openInTest(CrawledSitesComponent, {});
    await page.press('[data-new]');
    await page.type('[data-address]', 'wiki.intranet.example/start');
    (page.page.querySelector('input[name="way"][value="all"]') as HTMLInputElement).dispatchEvent(new Event('change'));
    const own = page.page.querySelector('[data-own-network]') as HTMLInputElement;
    own.checked = true;
    own.dispatchEvent(new Event('change'));
    await page.settle();
    await page.submit('#new-site');
    expect(api.post.mock.calls[0].slice(0, 2)).toEqual(['/api/v1/webcrawl/targets', {
      url: 'wiki.intranet.example/start', import_mode: 'automatic', watch_only: false, schedule: 'manual', max_depth: 6, allow_host: 'wiki.intranet.example',
    }]);
  });

  it('offers nothing that cannot be done: while crawling is off, or to somebody who may only read', async () => {
    setUp(server({}, { enabled: false }));
    const page = await openInTest(CrawledSitesComponent, {});
    expect(page.has('[data-off]')).toBe(true);
    expect(page.has('[data-new]')).toBe(false);
    expect((page.find('[data-read="s1"]') as HTMLButtonElement).disabled).toBe(true);

    TestBed.resetTestingModule();
    setUp(server(), ['knowledge_data_source.read']);
    const read = await openInTest(CrawledSitesComponent, {});
    expect(read.has('[data-new]')).toBe(false);
    expect(read.has('[data-read="s1"]')).toBe(false);
  });

  it('looks again while a site is being read', async () => {
    const api = server({ status: 'crawling' });
    setUp(api);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await openInTest(CrawledSitesComponent, {});
    const asked = api.getAllPages.mock.calls.length;
    vi.advanceTimersByTime(3000);
    await page.settle();
    expect(api.getAllPages.mock.calls.length).toBeGreaterThan(asked);
  });
});

describe('the page of one crawled site', () => {
  it('shows where each page stands and takes the chosen ones in', async () => {
    const api = server();
    setUp(api);
    const page = await openInTest(CrawledSiteComponent, { id: 's1' });
    const rows = page.rows('site-pages');
    expect(rows.find(row => row.includes('/hours'))).toContain('webcrawl.pageState.ready');
    expect(rows.find(row => row.includes('/terms'))).toContain('webcrawl.pageState.draft');
    expect(rows.find(row => row.includes('/old'))).toContain('webcrawl.fault.timeout');
    expect(page.has('[data-pick="p3"]')).toBe(false);

    await page.press('[data-choose-ready]');
    await page.press('[data-pick="p2"]');
    // Ticking is a change event, which a press on the box brings along.
    expect(page.text('[data-testid="page-bar"]')).toContain('webcrawl.chosen 2');
    await page.press('[data-publish]');
    expect(api.post.mock.calls.find(([path]) => path.endsWith('/import'))?.[1]).toEqual({ page_ids: ['p1', 'p2'], publish: true });
    expect(page.text('[role="status"]')).toContain('webcrawl.donePublished 2');
    expect(page.has('[data-testid="page-bar"]')).toBe(false);
  });

  it('puts the site’s text beside ours, and keeps ours', async () => {
    const api = server({ to_review: 1 });
    setUp(api);
    const page = await openInTest(CrawledSiteComponent, { id: 's1', tab: 'review' });
    expect(page.text('[data-added]')).toBe('Terms v2');
    expect(page.text('[data-removed]')).toBe('Terms v1');
    await page.press('[data-ours]');
    expect(api.post.mock.calls.at(-1)?.[0]).toBe('/api/v1/webcrawl/targets/s1/changes/p2/keep');
    await page.press('[data-theirs]');
    expect(api.post.mock.calls.at(-1)?.slice(0, 2)).toEqual(['/api/v1/webcrawl/targets/s1/import', { page_ids: ['p2'], publish: false }]);
  });

  it('says how long a crawl took and why it stopped early', async () => {
    setUp(server());
    const page = await openInTest(CrawledSiteComponent, { id: 's1', tab: 'crawls' });
    expect(page.rows('crawls')[0]).toContain('webcrawl.underAMinute');
    expect(page.rows('crawls')[0]).toContain('webcrawl.fault.page_limit 500');
  });

  it('saves changed settings under the version they began with', async () => {
    const api = server();
    setUp(api);
    const page = await openInTest(CrawledSiteComponent, { id: 's1', tab: 'settings' });
    expect(page.text('[data-rights]')).toContain('name of u-1');
    expect((page.find('[data-save]') as HTMLButtonElement).disabled).toBe(true);
    await page.press('[data-suggest]');
    expect((page.find('[data-include]') as HTMLTextAreaElement).value).toBe('/docs/*');
    await page.type('[data-levels]', '5');
    await page.choose('site-system', 'Intranet');
    await page.submit('[data-testid="site-settings"]');
    const [path, body, version] = api.patch.mock.calls[0] as unknown[];
    expect([path, version]).toEqual(['/api/v1/webcrawl/targets/s1', 4]);
    expect(body).toMatchObject({ include_patterns: '/docs/*', exclude_patterns: '', max_depth: 5, credential_ref: 'Intranet', schedule: 'daily' });
    expect(page.has('[data-drop]')).toBe(false);
  });

  it('leaves network and sign-in to who may decide them, and never sends them for anybody else', async () => {
    const api = server();
    setUp(api, ['knowledge_data_source.update']);
    const page = await openInTest(CrawledSiteComponent, { id: 's1', tab: 'settings' });
    expect(page.has('[data-host]')).toBe(false);
    await page.type('[data-levels]', '2');
    api.patch.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'x' }, null)) as never);
    await page.submit('[data-testid="site-settings"]');
    expect(Object.keys(api.patch.mock.calls[0][1])).not.toContain('allow_host');
    expect(page.text('[role="alert"]')).toContain('webcrawl.changedMeanwhile');
    expect((page.find('[data-levels]') as HTMLInputElement).value).toBe('2');
  });

  it('tells why a site could not be read, and where that is settled', async () => {
    setUp(server({ status: 'failed', last_error: 'credential' }));
    const page = await openInTest(CrawledSiteComponent, { id: 's1' });
    expect(page.text('[data-fault]')).toContain('webcrawl.fault.credential');
    expect(page.find('[data-fault]')?.getAttribute('data-tone')).toBe('danger');
    expect(page.has('[data-fault] button')).toBe(true);
  });

  it('says so when the site is not here, and waits for a slow answer', async () => {
    const api = server();
    setUp(api);
    const page = await openInTest(CrawledSiteComponent, { id: 'gone' });
    expect(page.text('base-message')).toContain('webcrawl.missing');
    TestBed.resetTestingModule();
    setUp({ ...server(), get: vi.fn(() => NEVER) } as never);
    const slow = await openInTest(CrawledSiteComponent, { id: 's1' });
    expect(slow.has('[role="tablist"]')).toBe(false);
  });
});
