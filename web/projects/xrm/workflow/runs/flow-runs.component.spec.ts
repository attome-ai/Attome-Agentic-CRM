import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { FlowRun } from '../services/workflow-admin.service';
import { FlowRunsComponent } from './flow-runs.component';

const RUN: FlowRun = {
  id: 'r1', definition_id: 'f1', flow: 'Lead approval', version_number: 3, status: 'failed', started_at: '2026-11-03T10:00:00Z', completed_at: '2026-11-03T10:00:02Z',
  entity: 'lead', record_id: 'l1', error: 'The person has no email address.',
};
const ROOT = '/api/v1/workflow/';
const flows = [{ id: 'f1', name: 'Lead approval' }, { id: 'f2', name: 'Welcome' }];

async function open(items: FlowRun[] = [RUN], inputs: Record<string, string> = {}) {
  const page = adminPage(ROOT, { instances: { items, total: items.length, page: 1, page_size: 50 }, definitions: flows });
  return { ...page, ...await openInTest(FlowRunsComponent, inputs) };
}

describe('FlowRunsComponent', () => {
  it('shows the flow, the record, how it ended and why, never an id', async () => {
    const page = await open();
    const [row] = page.rows('flow-runs');
    expect(row).toMatch(/Lead approval.*The person has no email address\..*name of l1.*flowWords\.runs\.failed/);
    expect(row).not.toMatch(/r1|f1/);
    expect(page.find('a.cell-link, [data-testid="flow-runs"] a')?.getAttribute('href')).toBe('/xrm/admin/workflow/instances/r1');
  });

  it('asks the server for one flow and one state, and keeps both in the address', async () => {
    const page = await open([RUN], { flow: 'f1', state: 'failed' });
    expect(page.asked.filter(([path]) => path === 'instances').at(-1)?.[1]).toMatchObject({ definition_id: 'f1', status: 'failed', page: '1' });
    await page.type('[data-state]', 'paused', 'change');
    expect(page.navigate.mock.calls.at(-1)?.[1]).toMatchObject({ queryParams: { state: 'paused' }, queryParamsHandling: 'merge' });
    await page.type('[data-flow]', '', 'change');
    expect(page.navigate.mock.calls.at(-1)?.[1]).toMatchObject({ queryParams: { flow: null } });
  });

  it('tells an empty list from filters that let nothing through', async () => {
    expect((await open([])).text('base-data-table')).toContain('flowRuns.none');
  });

  it('says so when the filters let nothing through', async () => {
    expect((await open([], { state: 'paused' })).text('base-data-table')).toContain('flowRuns.nothingFits');
  });
});
