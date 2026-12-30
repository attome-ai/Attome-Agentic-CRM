import { TestBed } from '@angular/core/testing';
import { ScreenService, UnsavedWork, apiErrorOf } from '@attome/base';
import { type GraphDoc, GraphCanvasComponent, edgeKey } from '@attome/xrm/canvas';
import { throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { type AdminPageOptions, adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { WorkflowDesignerComponent } from './workflow-designer.component';

// The page of one version of a flow: drawing, settings, trying, saving, publishing.

const node = (id: string, type: string, config: Record<string, unknown> = {}, x = 0) => ({ id, type, config, ports: { x, y: 40 } });
const FLOW: GraphDoc = {
  nodes: [node('t', 'trigger', {}, 40), node('c', 'condition', { field: 'status', op: 'eq', value: 'new' }, 320), node('w', 'wait', { delay_seconds: 60 }, 600)],
  edges: [{ from_node: 't', from_port: 'out', to_node: 'c', to_port: 'value' }, { from_node: 'c', from_port: 'true', to_node: 'w', to_port: 'in' }],
};
const summary = (id: string, version_number: number, status: string) => ({ id, version_number, status, published_at: null, row_version: 1 });
const version = (id: string, number: number, status = 'draft', graph: unknown = FLOW, row_version = 7) => ({ id, definition_id: 'd1', version_number: number, graph, status, published_at: null, row_version, created_at: '2026-11-03T00:00:00Z' });
const flow = (more: object = {}) => ({ id: 'd1', logicalname: 'welcome', name: 'Welcome new leads', is_active: true, row_version: 1, kind: 'flow', versions: [summary('v1', 1, 'published'), summary('v2', 2, 'draft')], ...more });
const APP = (key: string, more: object = {}) => ({ key, module: 'marketing', available: true, licensed: true, config_schema: {}, ...more });
const ROOT = '/api/v1/';
const FLOWS = 'workflow/definitions';
const D1 = `${FLOWS}/d1`;
const V2 = `${D1}/versions/v2`;
const V1 = `${D1}/versions/v1`;
const ANSWERS: Record<string, unknown> = {
  [D1]: flow(), [V2]: version('v2', 2), [V1]: version('v1', 1, 'published'),
  'workflow/step-handlers': { items: [APP('marketing.list_add'), APP('sales.locked', { licensed: false }), APP('sales.off', { available: false })] },
  [`patch ${V2}`]: version('v2', 2, 'draft', FLOW, 8),
};

async function open(answers: Record<string, unknown> = {}, { versionId = 'v2', ...options }: AdminPageOptions & { versionId?: string } = {}) {
  const server = adminPage(ROOT, { ...ANSWERS, ...answers }, options);
  const page = await openInTest(WorkflowDesignerComponent, { definitionId: 'd1', versionId });
  const canvas = page.part(GraphCanvasComponent);
  const now = () => canvas.stack().doc();
  const choose = async (id: string) => { canvas.selectNode(id); await page.settle(); };
  return {
    ...server, ...page, canvas, choose, now, lines: () => now().edges.map(edgeKey), state: () => page.text('[data-testid="designer-status"]'), says: () => page.text('[role="alert"], .notice[data-tone="good"]'),
    marks: (id: string) => [...page.page.querySelectorAll(`[data-node="${id}"] [data-tone]`)].map(one => one.getAttribute('data-tone')),
    /** Something in the menu for more. */
    more: async (what: string) => { await page.press('[data-testid="flow-more"]'); await page.press(`[data-open="${what}"]`); },
  };
}

describe('designing a flow', () => {
  it('shows its steps with what they are about, and says which version this is', async () => {
    const page = await open();
    expect([page.text('h1'), page.state()]).toEqual(['Welcome new leads', 'flowDesigner.kind.flow · canvas.savedAs 2']);
    expect(page.page.querySelectorAll('[data-testid="graph-node"]')).toHaveLength(3);
    expect(page.find('[data-node="c"]').getAttribute('aria-label')).toContain('Condition, Status eq New');
    expect(page.has('[data-testid="flow-nothing-chosen"]')).toBe(true);
    expect(page.find('[data-testid="designer-back"]').getAttribute('href')).toContain('id=d1');
  });

  it('offers the steps this deployment can run, and only what fits where one is to go', async () => {
    const page = await open();
    const offered = () => [...page.page.querySelectorAll('[data-add]')].map(one => one.getAttribute('data-add'));
    expect([page.has('[data-palette="apps"] [data-add="marketing.list_add"]'), offered().some(key => key?.startsWith('sales.'))]).toEqual([true, false]);
    expect(offered()).not.toContain('agent_step');
    // What a flow starts with follows nothing.
    page.find('[data-node="t"] [data-testid="graph-port-out"]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    await page.settle();
    expect(offered()).not.toContain('trigger');
    expect(offered()).toContain('wait');
  });

  it('puts a new step behind the chosen one, with its settings beside it', async () => {
    const page = await open();
    await page.choose('w');
    await page.press('[data-add="webhook"]');
    expect(page.lines()).toContain('w:out>webhook_1:body');
    expect([page.text('[data-testid="flow-step"] h2'), page.text('[data-testid="flow-step-problems"]')]).toEqual(['Webhook', 'flowDesigner.problem.missing Url']);
    await page.type('#step-url', 'https://hooks.example.test/x');
    expect([page.now().nodes.at(-1)?.config, page.has('[data-testid="flow-step-problems"]')]).toEqual([{ url: 'https://hooks.example.test/x' }, false]);
    expect(page.find('[data-node="webhook_1"]').getAttribute('aria-label')).toContain('hooks.example.test/x');
  });

  it('saves what is drawn against the version it was read at', async () => {
    const page = await open();
    const unsaved = () => TestBed.inject(UnsavedWork).any();
    expect(page.find<HTMLButtonElement>('[data-testid="designer-save"]').disabled).toBe(true);
    await page.choose('w');
    await page.type('#step-delay_seconds', '5');
    expect([page.state(), unsaved()]).toEqual(['flowDesigner.kind.flow · canvas.unsaved', true]);
    await page.press('[data-testid="designer-save"]');
    const [verb, path, body] = page.sent[0] as [string, string, { graph: GraphDoc; row_version: number }];
    expect([verb, path, body.row_version, body.graph.nodes[2].config]).toEqual(['patch', V2, 7, { delay_seconds: 300 }]);
    expect([page.state(), unsaved()]).toEqual(['flowDesigner.kind.flow · canvas.savedAs 2', false]);
    // The next time against what the server made of it.
    await page.type('#step-delay_seconds', '9');
    await page.press('[data-testid="designer-save"]');
    expect((page.sent[1][2] as { row_version: number }).row_version).toBe(8);
  });

  // negative
  it('keeps what was drawn when it cannot be saved, and says why', async () => {
    const page = await open({ [`patch ${V2}`]: throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'x' }, null)) });
    await page.choose('w');
    await page.type('#step-delay_seconds', '5');
    await page.press('[data-testid="designer-save"]');
    expect([page.has('[role="alert"]'), page.state(), page.now().nodes[2].config]).toEqual([true, 'flowDesigner.kind.flow · canvas.unsaved', { delay_seconds: 300 }]);
  });

  // negative
  it('says so when the flow cannot be read, and asks again', async () => {
    const server = adminPage(ROOT, ANSWERS);
    delete server.all[D1];
    const page = await openInTest(WorkflowDesignerComponent, { definitionId: 'd1', versionId: 'v2' });
    expect(page.text('base-message')).toContain('words for the error');
    server.all[D1] = flow();
    await page.press('base-message button');
    expect(page.text('h1')).toBe('Welcome new leads');
  });
});

describe('publishing a flow', () => {
  const PUBLISH = `post ${V2}/publish`;

  it('saves it first, and reads the flow again', async () => {
    const page = await open({ [PUBLISH]: version('v2', 2, 'published') });
    await page.choose('w');
    await page.type('#step-delay_seconds', '5');
    page.all[V2] = version('v2', 2, 'published');
    page.all[D1] = flow({ versions: [summary('v1', 1, 'archived'), summary('v2', 2, 'published')] });
    await page.press('[data-testid="designer-publish"]');
    expect(page.sent.map(([verb, path]) => `${verb} ${path}`)).toEqual([`patch ${V2}`, PUBLISH]);
    expect([page.says(), page.has('[data-testid="flow-readonly"]'), page.has('[data-add]')]).toEqual(['flowDesigner.published', true, false]);
  });

  // negative
  it('waits for what is wrong, and says how much that is and where', async () => {
    const page = await open({ [V2]: version('v2', 2, 'draft', { ...FLOW, edges: [] }) });
    await page.choose('w');
    await page.press('[data-testid="designer-publish"]');
    expect([page.sent, page.says()]).toEqual([[], 'flowDesigner.notYet 3 3']);
    // The list of it, each leading to its step.
    expect(page.text('xrm-design-checks')).toContain('flowDesigner.problem.required');
    expect(page.marks('c')).toEqual(['problem']);
    await page.press('xrm-design-checks button');
    expect(page.canvas.selectedNodes()).toEqual(['c']);
  });

  describe('of a journey', () => {
    const JOURNEY = {
      [D1]: flow({ kind: 'journey' }), marketing_journey: { items: [{ id: 'j1' }] }, 'marketing/journeys/j1/counts': { definition_id: 'd1', enrolled: 0, converted: 0, conversion: 0, nodes: [] },
      'marketing/journeys/j1/versions/v2/preview': { items: [{ node_id: 'w', waiting_count: 4, exists_in_new: true, movable_count: 4 }] },
      'post marketing/journeys/j1/publish': { journey_id: 'j1', version_id: 'v2', moved: 4, kept: 0 },
    };

    it('asks first what becomes of the people in it', async () => {
      const page = await open(JOURNEY);
      await page.press('[data-testid="designer-publish"]');
      await page.settle();
      expect([page.sent, page.rows('journey-waiting')]).toEqual([[], [expect.stringMatching(/^flowWords\.named Wait 1 min ?4 ?4$/)]]);
      page.all[V2] = version('v2', 2, 'published');
      await page.press('input[value="move_matching"]');
      await page.press('[data-testid="journey-publish"]');
      expect(page.sent).toEqual([['post', 'marketing/journeys/j1/publish', { version_id: 'v2', version_mode: 'move_matching' }]]);
      expect([page.says(), page.has('[data-testid="publish-journey"]'), page.has('[data-testid="flow-readonly"]')]).toEqual(['flowDesigner.publishedJourney 4 0', false, true]);
    });

    it('can show the way of one person', async () => {
      const page = await open(JOURNEY);
      await page.more('person');
      await page.settle();
      expect(page.has('[data-panel="person"] [data-testid="person-path"]')).toBe(true);
    });

    // regression: whoever may not see journeys could not open the flow of one either.
    it('opens for somebody who may not see journeys, and is published like any other flow', async () => {
      const { all } = { all: { ...JOURNEY, [`post ${V2}/publish`]: version('v2', 2, 'published') } as Record<string, unknown> };
      delete all['marketing_journey'];
      const page = await open(all);
      expect(page.text('h1')).toBe('Welcome new leads');
      await page.press('[data-testid="designer-publish"]');
      expect(page.sent.map(([verb, path]) => `${verb} ${path}`)).toEqual([`post ${V2}/publish`]);
    });
  });
});

describe('a published version', () => {
  it('is only read, and leads to the draft there is', async () => {
    const page = await open({}, { versionId: 'v1' });
    expect([page.has('[data-testid="designer-publish"]'), page.has('[data-add]'), page.text('[data-testid="flow-new-version"]')]).toEqual([false, false, 'flowDesigner.openDraft']);
    await page.choose('w');
    expect(page.find<HTMLFieldSetElement>('xrm-flow-settings fieldset').disabled).toBe(true);
    await page.press('[data-testid="flow-new-version"]');
    expect([page.sent, page.navigate.mock.lastCall?.[0]]).toEqual([[], ['/xrm/admin/workflow/definitions', 'd1', 'versions', 'v2']]);
  });

  it('is changed in a new one that starts from it, when there is no draft', async () => {
    const page = await open({ [D1]: flow({ versions: [summary('v1', 1, 'published')] }), [`post ${D1}/versions`]: version('v3', 3) }, { versionId: 'v1' });
    await page.press('[data-testid="flow-new-version"]');
    expect(page.sent).toEqual([['post', `${D1}/versions`, { graph: FLOW }]]);
    expect(page.navigate).toHaveBeenCalledWith(['/xrm/admin/workflow/definitions', 'd1', 'versions', 'v3']);
  });

  it('gives way to another one without what was open or said about it', async () => {
    const page = await open({ [`post ${V2}/publish`]: version('v2', 2, 'published') });
    await page.press('[data-testid="flow-open-try"]');
    expect(page.has('[data-panel="try"]')).toBe(true);
    await page.give({ versionId: 'v1' });
    expect([page.has('[data-panel="try"]'), page.state()]).toEqual([false, 'flowDesigner.kind.flow · canvas.savedAs 1']);
  });
});

describe('looking into a flow', () => {
  const TRIED = { status: 'completed', trace: [{ node_id: 't', status: 'succeeded' }, { node_id: 'c', status: 'succeeded', taken_port: 'true' }, { node_id: 'w', status: 'waiting' }].map(one => ({ node_type: 'x', taken_port: null, output: null, would_have: null, error: null, ...one })) };

  it('a try lights its way, until the flow is changed', async () => {
    const page = await open({ [`post ${V2}/simulate`]: TRIED });
    await page.press('[data-testid="flow-open-try"]');
    await page.submit('[data-testid="flow-try"] form');
    expect([page.marks('t'), page.marks('w')]).toEqual([['ran'], ['ran']]);
    expect(page.page.querySelectorAll('.gc-wire--lit')).toHaveLength(2);
    await page.choose('w');
    await page.type('#step-delay_seconds', '5');
    expect([page.marks('t'), page.page.querySelectorAll('.gc-wire--lit').length, page.has('[data-testid="try-result"]')]).toEqual([[], 0, false]);
  });

  it('its tests shade what none of them reaches, until they are closed', async () => {
    const page = await open({ [`${V2}/coverage`]: { tests: [{ id: 'a', name: 'A', blocking: true, passed: true, failures: [] }], covered: ['t', 'c'], uncovered: ['w'] } });
    await page.more('tests');
    await page.press('[data-testid="tests-run"]');
    expect([page.marks('t'), page.marks('w')]).toEqual([[], ['uncovered']]);
    await page.press('[data-testid="flow-panel-close"]');
    expect([page.has('[data-panel]'), page.marks('w')]).toEqual([false, []]);
  });

  it('compares it with the version before', async () => {
    const page = await open({ [V1]: version('v1', 1, 'published', { nodes: FLOW.nodes.slice(0, 2), edges: FLOW.edges.slice(0, 1) }) });
    await page.more('compare');
    expect([...page.page.querySelectorAll('[data-testid="compare-rows"] [data-what]')].map(one => one.getAttribute('data-what'))).toEqual(['added']);
  });

  it('is a list of steps on a phone, where one is chosen as well', async () => {
    const page = await open({}, { providers: [{ provide: ScreenService, useValue: { phone: () => true } }] });
    expect(page.find('xrm-graph-canvas').hidden).toBe(true);
    await page.press('[data-testid="step-list"] [data-step="w"]');
    expect([page.text('[data-testid="flow-step"] h2'), page.find('[data-step="w"]').getAttribute('aria-current')]).toEqual(['Wait', 'true']);
    await page.press('[data-view="drawing"]');
    expect([page.find('xrm-graph-canvas').hidden, page.has('[data-testid="step-list"]')]).toEqual([false, false]);
  });

  it('opens the flow that a step starts: its draft, else its newest version', async () => {
    const sub = (name: string) => version('v2', 2, 'draft', { nodes: [node('t', 'trigger'), node('s', 'sub_workflow', { definition_logicalname: name }, 300)], edges: [{ from_node: 't', from_port: 'out', to_node: 's', to_port: 'input' }] });
    const child = { ...flow(), id: 'd2', logicalname: 'child', versions: [summary('c1', 1, 'published'), summary('c2', 2, 'published')] };
    const page = await open({ [V2]: sub('child'), [FLOWS]: [{ id: 'd2', logicalname: 'child', name: 'Child' }], [`${FLOWS}/d2`]: child });
    await page.press('[data-testid="graph-open-subflow"]');
    expect(page.navigate).toHaveBeenCalledWith(['/xrm/admin/workflow/definitions', 'd2', 'versions', 'c2']);
    // negative: one that is not there any more is said, not opened.
    page.all[FLOWS] = [];
    page.navigate.mockClear();
    await page.press('[data-testid="graph-open-subflow"]');
    expect([page.says(), page.navigate.mock.calls.length]).toEqual(['flowDesigner.subflowMissing Child', 0]);
  });
});
