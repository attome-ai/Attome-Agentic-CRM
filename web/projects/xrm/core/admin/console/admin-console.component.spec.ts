import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MenuService } from '@attome/xrm/core/admin/data';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TEST_MENU, menuItem } from '../../../testing/menu';
import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { AdminConsoleComponent } from './admin-console.component';

const SETTINGS = [
  { key: 'core.locale', area: 'general', description: 'Preferred language and region', description_ar: 'اللغة والمنطقة المفضلة', id: 's-1' },
  { key: 'auth.mfa_required', area: 'security', description: 'Require a second factor', description_ar: 'اشتراط عامل ثانٍ', id: null },
];
const PAGES = ['Caches', 'Failed jobs', 'Schedules', 'Backups', 'Upgrades', 'Drills', 'Limits', 'Profiler'];
const ADMINISTRATION = menuItem('Administration', '/xrm/admin/console', [
  menuItem('People', '', [menuItem('Users', '/xrm/admin/security/users/list')]),
  menuItem('Operations', '', PAGES.map(name => menuItem(name, `/xrm/admin/${name.toLowerCase().replace(' ', '-')}`))),
  menuItem('Nothing in it', '', []),
]);
const WELL = { capabilities: { gated_routes: [] }, outbound: [] };

describe('The first page of Administration', () => {
  /** `facts` answer by address, a number is a refusal with that status; whatever is not named there is well. */
  const open = async (facts: Record<string, unknown> = {}) => {
    const get = vi.fn((path: string, query?: Record<string, string>) => typeof facts[path] === 'number'
      ? throwError(() => apiErrorOf(facts[path] as number, { error: { code: facts[path] === 403 ? 'forbidden' : 'internal', message: 'masked' } }, null)) : of(
      facts[`${path}?${query?.['queue'] ?? ''}`] ?? facts[path]
      ?? (path === '/api/v1/admin/settings' ? { items: SETTINGS } : path === '/health/dependencies' ? WELL : path === '/api/v1/admin/backup' ? { runs_here: false } : { items: [], total: 0 })));
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({ get }),
        { provide: MenuService, useValue: { state: signal('ready'), administration: signal(ADMINISTRATION), load: () => undefined } },
      ],
    });
    return { get, ...await openInTest(AdminConsoleComponent) };
  };
  const all = (page: HTMLElement, selector: string, name: string): (string | null)[] =>
    [...page.querySelectorAll(selector)].map(found => found.getAttribute(name));

  it('has a card for each area of the menu that has pages, and shows the rest of a long one on request', async () => {
    const { page, press, find } = await open();
    expect(all(page, '[data-area]', 'data-area')).toEqual(['People', 'Operations']);
    expect(find('[data-area="Operations"]').querySelectorAll('a')).toHaveLength(6);
    await press('[data-area="Operations"] button');
    expect([...find('[data-area="Operations"]').querySelectorAll('a')].map(link => link.textContent)).toEqual(PAGES);
  });

  it('finds pages by name, and settings by their English or Arabic description', async () => {
    const { page, type, has, get } = await open();
    expect(get).not.toHaveBeenCalledWith('/api/v1/admin/settings', undefined);
    await type('[data-console-search]', 'jobs');
    expect(all(page, '[data-page]', 'data-page')).toEqual(['/xrm/admin/failed-jobs']);
    await type('[data-console-search]', 'second factor');
    expect(all(page, '[data-setting]', 'data-setting')).toEqual(['auth.mfa_required']);
    await type('[data-console-search]', 'اللغة');
    expect(all(page, '[data-setting]', 'data-setting')).toEqual(['core.locale']);
    await type('[data-console-search]', 'nothing like it');
    expect(has('base-message')).toBe(true);
  });

  it('says nothing about a deployment that is well', async () => {
    const { has } = await open();
    expect(has('[data-testid="attention"]')).toBe(false);
  });

  it('names what needs attention, the most serious first, each with the page to go to', async () => {
    const { page } = await open({
      '/health/dependencies': { capabilities: { gated_routes: [{ capability: 'email', state: 'unavailable' }] }, outbound: [{ service: 'smtp', state: 'closed' }] },
      '/api/v1/admin/jobs/dead-letter?fast': { total: 2 }, '/api/v1/admin/jobs/dead-letter?batch': { total: 1 },
      '/api/v1/admin/metadata/conflicts': { total: 4 },
    });
    expect(all(page, '[data-line]', 'data-line')).toEqual(['silent', 'failedJobs', 'conflicts']);
    expect(page.querySelector('[data-line="failedJobs"]')?.textContent).toContain('3');
    expect(all(page, '[data-line] a', 'href')).toEqual(['/xrm/admin/dependencies', '/xrm/admin/jobs/failed', '/xrm/admin/metadata-conflicts']);
  });

  it('names what could not be checked and asks again, but not what this person may not ask about', async () => {
    const facts: Record<string, unknown> = { '/api/v1/admin/backup': 500, '/api/v1/admin/jobs/dead-letter': 500, '/api/v1/admin/metadata/conflicts': 403 };
    const { find, has, press } = await open(facts);
    expect(find('[data-testid="unanswered"] span').textContent).toBe('adminConsole.unanswered adminConsole.check.backup and adminConsole.check.jobs');
    expect(has('[data-testid="attention"]')).toBe(false);
    facts['/api/v1/admin/backup'] = { runs_here: false };
    facts['/api/v1/admin/jobs/dead-letter'] = { total: 1 };
    await press('[data-testid="unanswered"] button');
    expect(has('[data-testid="unanswered"]')).toBe(false);
    expect(has('[data-line="failedJobs"]')).toBe(true);
  });

  it('does not say "nothing found" when the settings could not be searched', async () => {
    const facts: Record<string, unknown> = { '/api/v1/admin/settings': 500 };
    const { has, press, type, page } = await open(facts);
    await type('[data-console-search]', 'second factor');
    expect(has('[data-testid="message-error"]')).toBe(true);
    expect(has('[data-testid="message-empty"]')).toBe(false);
    delete facts['/api/v1/admin/settings'];
    await press('[data-testid="try-again"]');
    expect(all(page, '[data-setting]', 'data-setting')).toEqual(['auth.mfa_required']);
  });

  it('knows no page the menu does not have', async () => {
    const { type, has } = await open();
    await type('[data-console-search]', TEST_MENU[1].name);
    expect(has('[data-page]')).toBe(false);
  });
});
