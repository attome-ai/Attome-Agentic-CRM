import { afterEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { FlowRunDetail, FlowStepRun } from '../services/workflow-admin.service';
import { FlowRunComponent } from './flow-run.component';

const step = (node_id: string, status: string, second: number, more: Partial<FlowStepRun> = {}): FlowStepRun => ({
  node_id, status, attempt_count: 1, last_error: null, started_at: `2026-11-03T10:00:0${second}Z`, completed_at: `2026-11-03T10:00:0${second + 1}Z`, round: 0,
  input: { from: node_id }, output: { to: node_id }, ...more,
});
const GRAPH = {
  nodes: [{ id: 'n1', type: 'trigger', config: { entity: 'lead' } }, { id: 'n2', type: 'webhook', config: {} }, { id: 'n3', type: 'wait', config: {} }],
  edges: [{ from_node: 'n1', from_port: 'out', to_node: 'n2', to_port: 'body' }, { from_node: 'n2', from_port: 'response', to_node: 'n3', to_port: 'in' }],
};
const RUN: FlowRunDetail = {
  id: 'r1', definition_id: 'f1', definition_version_id: 'v3', flow: 'Lead approval', version_number: 3, status: 'failed',
  started_at: '2026-11-03T10:00:00Z', completed_at: '2026-11-03T10:00:03Z', entity: 'lead', record_id: 'l1', started_by: '00000000-0000-0000-0000-00570f100001',
  context: { entity_logicalname: 'lead', record_id: 'l1', operation: 'update' }, row_version: 7,
  node_runs: [step('n2', 'failed', 1, { last_error: 'The address did not answer.', attempt_count: 3 }), step('n1', 'succeeded', 0)],
};

async function open(run: Partial<FlowRunDetail> = {}, options: Parameters<typeof adminPage>[2] = {}) {
  const page = adminPage('/api/v1/workflow/', { 'instances/r1': { ...RUN, ...run }, 'definitions/f1/versions/v3': { graph: GRAPH }, 'post instances/r1/test': { id: 't1', name: 'Lead approval, 3 Nov' } }, options);
  return { ...page, ...await openInTest(FlowRunComponent, { id: 'r1' }) };
}

describe('FlowRunComponent', () => {
  afterEach(() => vi.useRealTimers());

  it('names the flow and the record, and says where it stopped and why', async () => {
    const page = await open();
    expect(page.text('h1')).toContain('Lead approval');
    expect(page.text('[data-testid="run-state"]')).toContain('flowWords.runs.failed');
    expect(page.text('[data-testid="run-fault"]')).toMatch(/workflowNodeType\.webhook.*The address did not answer\./);
    expect(page.text('[data-testid="run-facts"]')).toMatch(/name of l1.*flowRuns\.by\.update.*3 sec/);
    // The step that failed stands open.
    expect(page.text('[data-testid="run-step"]')).toMatch(/workflowNodeType\.webhook.*flowRuns\.tries\s*3/);
    expect(page.text('[data-testid="step-input"]')).toContain('"from": "n2"');
  });

  it('names whoever started it, or its schedule', async () => {
    expect((await open({ started_by: 'u-5', context: {} })).text('[data-testid="run-facts"]')).toContain('name of u-5');
  });

  it('says that its schedule started it', async () => {
    expect((await open({ started_by: 'u-5', context: { trigger: 'schedule' } })).text('[data-testid="run-facts"]')).toContain('flowRuns.by.schedule');
  });

  it('can be followed step by step', async () => {
    const page = await open();
    const marks = (id: string) => page.find(`[data-node="${id}"]`)?.getAttribute('data-marks') ?? '';
    expect(marks('n2')).toContain('failed');
    await page.press('[data-go="back"]');
    expect(page.text('[data-testid="run-place"]')).toMatch(/1.*2/);
    expect([marks('n1'), marks('n2')]).toEqual([expect.stringContaining('ran'), '']);
    expect(page.text('[data-testid="run-step"]')).toContain('workflowNodeType.trigger');
    await page.press('[data-go="on"]');
    expect(marks('n2')).toContain('failed');
    expect(page.has('[data-testid="graph-undo"]')).toBe(false);
  });

  it('runs a failed one again with the version it was read at', async () => {
    const page = await open();
    expect(page.has('[data-act="pause"]')).toBe(false);
    await page.press('[data-act="retry"]');
    expect(page.sent).toEqual([['post', 'instances/r1/retry', { row_version: 7 }]]);
    expect(page.text('[data-done]')).toContain('flowRuns.said.retry');
  });

  // negative: the run went on while somebody looked at it.
  it('says so when the run has moved on', async () => {
    const page = await open({ status: 'waiting' }, { refuse: 'instances' });
    await page.press('[data-act="pause"]');
    expect(page.text('[data-failed]')).toContain('flowRuns.moved');
  });

  it('asks before it stops a run', async () => {
    const page = await open({ status: 'paused' });
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-testid="run-more"] button, base-menu button');
    await page.press('[data-act="stop"]');
    expect(page.sent).toEqual([]);
    await page.press('base-menu button');
    await page.press('[data-act="stop"]');
    expect(page.sent.map(([, path]) => path)).toEqual(['instances/r1/cancel']);
  });

  it('makes a test of a failed run for whoever may, and links to it', async () => {
    const page = await open();
    await page.press('base-menu button');
    await page.press('[data-act="test"]');
    expect(page.text('[data-testid="made-test"]')).toContain('Lead approval, 3 Nov');
  });

  it('offers no test to anybody else', async () => {
    const page = await open({}, { holds: privilege => privilege !== 'admin.deployment' });
    await page.press('base-menu button');
    expect([page.has('[data-open-flow]'), page.has('[data-act="test"]')]).toEqual([true, false]);
  });

  it('reads a run that still goes on again and again, its drawing only once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = adminPage('/api/v1/workflow/', { 'instances/r1': { ...RUN, status: 'running' }, 'definitions/f1/versions/v3': { graph: GRAPH } });
    const { fixture } = await openInTest(FlowRunComponent, { id: 'r1' });
    const times = (path: string) => page.asked.filter(([asked]) => asked === path).length;
    const before = times('instances/r1');
    vi.advanceTimersByTime(5100);
    fixture.detectChanges();
    expect(times('instances/r1')).toBe(before + 1);
    page.all['instances/r1'] = { ...RUN, status: 'completed' };
    vi.advanceTimersByTime(5100);
    fixture.detectChanges();
    const after = times('instances/r1');
    vi.advanceTimersByTime(20_000);
    fixture.detectChanges();
    expect(times('instances/r1')).toBe(after);
    expect(times('definitions/f1/versions/v3')).toBe(1);
  });
});
