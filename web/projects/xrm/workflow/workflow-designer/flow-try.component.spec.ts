import { TestBed } from '@angular/core/testing';
import type { GraphDoc } from '@attome/xrm/canvas';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { FlowWords } from '../flow-words';
import type { SimulateResponse } from '../services/workflow-admin.service';
import { FlowLists } from './flow-lists';
import { FlowTryComponent, wouldBe } from './flow-try.component';

const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, config, ports: { x: 0, y: 0 } });
const FLOW: GraphDoc = {
  nodes: [node('t', 'trigger', { trigger_type: 'create', entity_logicalname: 'lead' }), node('ask', 'approval'), node('set', 'update_record', { entity: 'lead' }), node('tell', 'send_notification', { subject: 'Welcome' }), node('mail', 'module_step', { handler: 'marketing.send_email' })],
  edges: [
    { from_node: 't', from_port: 'out', to_node: 'ask', to_port: 'payload' }, { from_node: 'ask', from_port: 'approved', to_node: 'set', to_port: 'record_id' }, { from_node: 'set', from_port: 'record', to_node: 'tell', to_port: 'variables' },
  ],
};
const trace = (node_id: string, node_type: string, status: string, more: object = {}) => ({ node_id, node_type, status, taken_port: null, output: null, would_have: null, error: null, ...more });
const ANSWER: SimulateResponse = {
  status: 'completed',
  trace: [
    trace('t', 'trigger', 'succeeded', { output: { entity: 'lead', record: {} } }),
    trace('ask', 'approval', 'succeeded', { taken_port: 'approved', output: { auto_decided: true } }),
    trace('set', 'update_record', 'succeeded', { output: { would_update: true, entity: 'lead', values: { status: 'Won', city: 'Riyadh' }, before: { status: 'New', city: 'Riyadh' } } }),
    trace('tell', 'send_notification', 'failed', { error: 'nobody to tell' }),
    trace('mail', 'module_step', 'succeeded', { output: { blocked: 'no_consent' } }),
    trace('gone', 'wait', 'skipped', { output: { seconds: 5 } }),
  ],
};

describe('trying a flow', () => {
  async function open(doc: GraphDoc = FLOW, answers: Record<string, unknown> = {}, ready = vi.fn(async () => true)) {
    const server = adminPage('/api/v1/', { 'post workflow/definitions/d1/versions/v1/simulate': ANSWER, ...answers }, { providers: [FlowLists] });
    const page = await openInTest(FlowTryComponent, { definitionId: 'd1', versionId: 'v1', doc, names: TestBed.inject(FlowWords).names(doc), ready });
    return { ...server, ...page, ready, run: () => page.submit('form'), step: (id: string) => page.text(`[data-testid="try-steps"] [data-step="${id}"]`) };
  }

  it('takes a record of the type it starts on, and what somebody would decide on the way', async () => {
    const page = await open();
    expect(page.find<HTMLButtonElement>('[data-testid="try-run"]').disabled).toBe(true);
    page.part(RecordPickerComponent).value.set('l-1');
    await page.type('[data-decide="ask"]', 'rejected', 'change');
    await page.run();
    expect(page.ready).toHaveBeenCalledOnce();
    expect(page.sent).toEqual([['post', 'workflow/definitions/d1/versions/v1/simulate', { trigger_payload: {}, approval_decisions: { ask: 'rejected' }, read_record: { entity: 'lead', id: 'l-1' } }]]);
  });

  it('says of each step what it would do, which way it went, and what held it back', async () => {
    const page = await open();
    page.part(RecordPickerComponent).value.set('l-1');
    await page.settle();
    await page.run();
    expect(page.text('[data-testid="try-result"]')).toBe('flowDesigner.try.is.completed');
    expect(page.step('ask')).toContain('flowWords.ways.approved');
    // What changes is said with what stands there now, the rest as it stays.
    expect([...page.page.querySelectorAll('[data-step="set"] .facts > *')].map(one => one.textContent)).toEqual(['Status', 'flowWords.turned New Won', 'City', 'Riyadh']);
    expect([page.step('tell'), page.step('mail')]).toEqual([expect.stringContaining('nobody to tell'), expect.stringContaining('No consent')]);
    // The start is no news, and a step that did not run did nothing.
    expect([page.has('[data-step="t"] .facts'), page.has('[data-step="gone"] .facts')]).toEqual([false, false]);
    const picked = vi.fn();
    page.fixture.componentInstance.picked.subscribe(picked);
    await page.press('[data-testid="try-steps"] [data-step="set"] button');
    expect(picked).toHaveBeenCalledWith('set');
  });

  it('of a flow that nothing starts by itself takes any values', async () => {
    const page = await open({ nodes: [node('t', 'trigger')], edges: [] });
    await page.type('[data-part="name"]', 'order_no');
    await page.press('[data-part="add"]');
    await page.type('[data-value="order_no"] [data-part="value"]', 'S-7');
    await page.run();
    expect(page.sent[0][2]).toEqual({ trigger_payload: { order_no: 'S-7' }, approval_decisions: {} });
  });

  it('of a flow that runs for the records of a list takes one of these', async () => {
    const page = await open({ nodes: [node('t', 'trigger', { trigger_type: 'schedule', for_each_record_of: 'v7' })], edges: [] }, { 'admin/views': [{ id: 'v7', name: 'Open tickets', entity_name: 'service_ticket', is_active: true, scope: 'shared' }] });
    expect(page.part(RecordPickerComponent).entity()).toBe('service_ticket');
  });

  // negative
  it('does not go on with what could not be saved', async () => {
    const page = await open({ nodes: [node('t', 'trigger')], edges: [] }, {}, vi.fn(async () => false));
    await page.run();
    expect([page.sent, page.has('[data-testid="try-result"]')]).toEqual([[], false]);
  });
});

it('what a step would write is told apart from what it only says about itself', () => {
  expect(wouldBe({ would_create: true, entity: 'lead', values: { name: 'A' }, input: {} })).toEqual({ entity: 'lead', values: { name: 'A' }, before: {} });
  expect(wouldBe({ id: 'x', matches: 2, hidden: null, before_error: 'y' })).toEqual({ entity: '', values: { id: 'x', matches: 2 }, before: {} });
  expect([wouldBe(null).values, wouldBe([1]).values]).toEqual([{}, {}]);
});
