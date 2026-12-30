import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { NEVER, type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { testAnswer, testChoice, testField } from '../../../../../testing/list';
import { openInTest } from '../../../../../testing/page';
import { recordProviders } from '../../../../../testing/record';
import { DashboardEditorComponent } from './dashboard-editor.component';

const AT = '/api/v1/attome-dashboard/r1';
const HEALTHY = { checked: 3, blocking: [], broken: [], warnings: [] };
const page = (id: string, name: string, data: Record<string, unknown> = {}) => ({ id, row_version: 1, data: { name, is_visible: true, ...data } });
const TREE = {
  dashboard: { id: 'r1', row_version: 1, data: {} }, pages: [page('p1', 'Sales'), page('p2', 'Stock', { is_visible: false })],
  sections: [{ id: 's1', row_version: 1, data: { page_id: 'p1' } }], widgets: [{ id: 'w1', row_version: 1, data: { section_id: 's1', title: 'Won this month' } }],
};
const VERSIONS = [
  { id: 'v2', row_version: 1, version_number: 2, label: 'With stock', published_at: '2026-12-02T08:00:00Z' },
  { id: 'v1', row_version: 1, version_number: 1, label: 'First', published_at: '2026-11-02T08:00:00Z' },
];

async function open(data: Record<string, unknown> = {}, answers: Record<string, (body?: unknown) => Observable<unknown>> = {}, id: string | null = 'r1') {
  const confirm = vi.fn(() => Promise.resolve(true));
  const record = recordProviders({
    entity: 'attome_dashboard', name: 'Dashboard', data: { name: 'Sales', lifecycle_status: 'draft', ...data },
    fields: [testField('name'), testChoice('visibility', ['private', 'team']), testField('published_version_id'), testChoice('lifecycle_status', ['draft', 'review'])],
  }, {
    [`${AT}/tree`]: () => of(TREE), [`${AT}/health-check`]: () => of(HEALTHY),
    'post /api/v1/query/execute': body => ((body as { entity: string }).entity === 'dashboard_version' ? of(testAnswer({ rows: VERSIONS })) : NEVER),
    ...answers,
  });
  TestBed.configureTestingModule({ providers: [...record.providers, { provide: DialogService, useValue: { confirm } }] });
  const opened = await openInTest(DashboardEditorComponent, { name: 'attome_dashboard', id });
  const tab = async (name: string) => {
    [...opened.page.querySelectorAll<HTMLElement>('[role="tab"]')].find(one => one.textContent?.includes(name))?.click();
    await opened.settle();
  };
  const steps = (kind: string) => [...opened.page.querySelectorAll(`${kind}[data-step]`)].map(one => one.getAttribute('data-step'));
  /** What was asked for besides the lists on the page. */
  const did = () => record.sent.filter(([path]) => path !== '/api/v1/query/execute');
  return { ...record, ...opened, confirm, tab, steps, did };
}

describe('The form of a dashboard', () => {
  it('asks only for its few own fields, and has pages and versions once it is there', async () => {
    const page = await open({}, {}, null);
    expect(page.page.querySelectorAll('attome-field-input')).toHaveLength(2);
    expect(page.page.textContent).not.toContain('dashboardForm.versions');
    expect(page.asked.some(path => path.includes('/tree'))).toBe(false);
  });

  it('offers the next step of its state as the page’s button, the others in its menu', async () => {
    const page = await open({ lifecycle_status: 'review', published_version_id: 'v1' });
    expect(page.steps('.btn-primary')).toEqual(['approve']);
    expect(page.steps('[role="menuitem"]')).toEqual(['unpublish', 'reject']);
  });

  it('lists its pages, says which nobody sees, and adds one without saving the dashboard', async () => {
    const page = await open({}, { [`post ${AT}/pages`]: () => of({ id: 'p3' }) });
    await page.tab('dashboardForm.pages');
    expect([...page.page.querySelectorAll('[data-testid="dashboard-pages"] li')].map(one => one.textContent?.includes('dashboardForm.hidden'))).toEqual([false, true]);
    await page.type('[data-testid="new-page"]', '  Service ');
    page.find('[data-testid="new-page"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await page.settle();
    expect(page.did()).toEqual([[`${AT}/pages`, { name: 'Service', sequence: 20, is_visible: true }]]);
    expect(page.asked.filter(path => path === `${AT}/tree`)).toHaveLength(2);
    expect(page.find<HTMLInputElement>('[data-testid="new-page"]').value).toBe('');
  });

  it('says which version people see, and offers to bring back another one', async () => {
    const page = await open({ lifecycle_status: 'published', published_version_id: 'v2' }, { [`post ${AT}/versions/v1/activate`]: () => of({ approval_pending: true }) });
    await page.tab('dashboardForm.versions');
    const rows = [...page.page.querySelectorAll('base-data-table tbody tr')].map(row => (row.textContent ?? '').replace(/\s+/g, ' '));
    expect(rows.map(row => row.includes('dashboardForm.live'))).toEqual([true, false]);
    expect(rows.map(row => row.includes('dashboardForm.activate'))).toEqual([false, true]);
    [...page.page.querySelectorAll<HTMLElement>('base-data-table button')].find(one => one.textContent?.includes('dashboardForm.activate'))?.click();
    await page.settle();
    expect(page.did().map(([path]) => path)).toEqual([`${AT}/versions/v1/activate`]);
    expect(page.page.textContent).toContain('dashboardForm.approvalPending');
  });

  it('says what keeps it from being published, and on which page and widget', async () => {
    const page = await open({ lifecycle_status: 'approved' }, {
      [`post ${AT}/publish`]: () => throwError(() => apiErrorOf(422, { error: 'validation_error' }, null)),
      [`${AT}/health-check`]: () => of({ ...HEALTHY, blocking: [{ code: 'missing_metric', message: '', widget_id: 'w1' }] }),
    });
    await page.press('[data-step="publish"]');
    expect(page.text('[data-testid="dashboard-problems"] li')).toBe('dashboardForm.problemAt Sales · Won this month dashboardForm.problems.missing_metric');
    expect(page.find('[data-testid="dashboard-problems"]').getAttribute('role')).toBe('alert');
  });

  it('asks before a page goes', async () => {
    const page = await open();
    page.confirm.mockResolvedValue(false);
    await page.tab('dashboardForm.pages');
    await page.press('[data-testid="dashboard-pages"] li:first-child button');
    expect(page.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'dashboardForm.deletePageAsk Sales', variant: 'danger' }));
    expect(page.page.querySelectorAll('[data-testid="dashboard-pages"] li')).toHaveLength(2);
  });
});
