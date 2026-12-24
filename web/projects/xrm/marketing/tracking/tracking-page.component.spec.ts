import { ATTOME_CONFIG } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { TrackingPageComponent, barShares, embedSnippet } from './tracking-page.component';
import { toSite } from './tracking.service';

const SITES = [{ id: 's0', name: 'Old site', site_key: 'old', enabled: false }, { id: 's1', name: 'Main site', site_key: 'main', domains: 'acme.sa', enabled: true }];
const REPORT = {
  site: 'main', days: 30, visits: 1200, identified: 18, sources: [{ label: 'newsletter', visits: 60 }, { label: 'google.com', visits: 30 }],
  landing_pages: [{ label: 'https://acme.sa/pricing', visits: 40 }], campaigns: [],
};
const visitor = (more: Record<string, unknown>) => ({ visitor_id: 'v', started_at: '2026-11-02T10:00:00Z', last_seen_at: '2026-11-02T10:04:00Z', page_count: 3, current_url: 'https://acme.sa/pricing', ...more });

async function open(inputs: Record<string, unknown> = {}, sites: unknown[] = SITES, report: unknown = REPORT) {
  const kit = adminPage('/api/v1/', {
    'post query/execute': { data: { records: sites } }, 'marketing/tracking/report': report,
    'marketing/tracking/live': { items: [visitor({ session_id: 'a', contact_ref: 'c1' }), visitor({ session_id: 'b' })], total: 2 },
  }, { providers: [
    { provide: ATTOME_CONFIG, useValue: { apiUrl: 'https://crm.acme.sa/' } },
    { provide: EntityService, useValue: { getSchema: () => of({ fields: [], allowed_actions: ['create'] }) } },
  ] });
  const page = await openInTest(TrackingPageComponent, inputs);
  const reads = (what: string) => kit.asked.filter(([path]) => path === `marketing/tracking/${what}`).map(([, query]) => query);
  return { ...kit, ...page, reads };
}

describe('website tracking (E14-T12)', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the first site that is switched on, its visits and who is there now by name', async () => {
    const page = await open();
    expect(page.reads('report')).toEqual([{ site: 'main', days: 30 }]);
    expect(page.text('[data-testid="tp-totals"]')).toContain('1,200');
    expect(page.page.querySelectorAll('[data-testid="tp-sources"] li')).toHaveLength(2);
    expect(page.text('[data-testid="tp-campaigns"]')).toContain('none.campaigns');
    expect(page.rows('tp-live').join(' ')).toContain('name of c1');
    expect(page.rows('tp-live').join(' ')).toContain('marketingTracking.anonymous');
    expect(page.text('[data-testid="tp-snippet"]')).toContain('https://crm.acme.sa/api/v1/track/script.js?site=main');
  });

  it('takes the site and the period from the address, and puts them there', async () => {
    const page = await open({ site: 'old', days: '7' });
    expect(page.reads('report')).toEqual([{ site: 'old', days: 7 }]);
    expect(page.has('[data-testid="tp-off"]')).toBe(true);
    await page.press('[data-days="90"]');
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { days: 90 } }));
    await page.type('[data-testid="tp-site"]', 'main', 'change');
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { site: 'main' } }));
  });

  it('puts the code first while nobody has visited', async () => {
    const page = await open({}, SITES, { ...REPORT, visits: 0, identified: 0 });
    const order = [...page.page.querySelectorAll('[data-testid="tp-snippet"], [data-testid="tp-totals"]')].map(one => one.getAttribute('data-testid'));
    expect(order).toEqual(['tp-snippet', 'tp-totals']);
  });

  it('looks again who is there, without being asked', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await open();
    expect(page.reads('live')).toHaveLength(1);
    vi.advanceTimersByTime(30_000);
    await page.settle();
    expect(page.reads('live')).toHaveLength(2);
    expect(page.reads('report')).toHaveLength(1);
  });

  it('offers to add the first site', async () => {
    const page = await open({}, []);
    expect(page.find('[data-testid="tp-no-sites"] [data-testid="tp-add-site"]').getAttribute('href')).toBe('/xrm/entity/marketing_tracked_site/form');
    expect(page.reads('report')).toEqual([]);
  });
});

describe('tracking helpers (E14-T12)', () => {
  it('builds the line of code with an escaped key and no doubled slash', () => {
    expect(embedSnippet('https://crm.acme.sa/', 'a b')).toBe('<script async src="https://crm.acme.sa/api/v1/track/script.js?site=a%20b"></script>');
  });

  it('scales bars to the largest row', () => {
    expect(barShares([{ label: 'a', visits: 50 }, { label: 'b', visits: 25 }])).toEqual([100, 50]);
    expect(barShares([])).toEqual([]);
  });

  it('reads a site record and drops one without a key', () => {
    expect(toSite({ id: 's1', site_key: ' main ', enabled: true, name: '' })).toEqual({ id: 's1', name: null, site_key: 'main', domains: null, enabled: true });
    expect(toSite({ id: 's2', site_key: '' })).toBeNull();
  });
});
