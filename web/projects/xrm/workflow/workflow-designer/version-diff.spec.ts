import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { GraphDoc, GraphDocNode } from '@attome/xrm/canvas';
import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { VersionSummary } from '../services/workflow-admin.service';
import { FlowLists } from './flow-lists';
import { VersionDiffComponent, defaultBase, diffGraphs } from './version-diff.component';

// M2-T4: what is different between two versions of a flow.

const node = (id: string, type: string, config: Record<string, unknown> = {}, x = 0): GraphDocNode => ({ id, type, config, ports: { x, y: 0 } });
const edge = (from_node: string, from_port: string, to_node: string, to_port: string) => ({ from_node, from_port, to_node, to_port });
const summary = (id: string, version_number: number, status = 'published'): VersionSummary => ({ id, version_number, status, published_at: null, row_version: 1 });

const OLD: GraphDoc = {
  nodes: [node('t', 'trigger'), node('hook', 'webhook', { url: 'https://a.test', retries: 1 }), node('gone', 'wait')],
  edges: [edge('t', 'out', 'hook', 'body'), edge('hook', 'response', 'gone', 'in')],
};
const NEW: GraphDoc = {
  nodes: [node('t', 'trigger', {}, 500), node('hook', 'webhook', { url: 'https://b.test', retries: 1 }), node('fresh', 'join')],
  edges: [edge('t', 'out', 'hook', 'body'), edge('hook', 'response', 'fresh', 'in')],
};

describe('diffGraphs', () => {
  it('lists added, removed and changed nodes with their settings, and connections', () => {
    const d = diffGraphs(OLD, NEW);
    expect(d.added.map(n => n.id)).toEqual(['fresh']);
    expect(d.removed.map(n => n.id)).toEqual(['gone']);
    expect(d.changed).toEqual([{ id: 'hook', type: 'webhook', typeBefore: null, settings: [{ key: 'url', before: 'https://a.test', after: 'https://b.test' }] }]);
    expect(d.edgesAdded).toEqual([edge('hook', 'response', 'fresh', 'in')]);
    expect(d.edgesRemoved).toEqual([edge('hook', 'response', 'gone', 'in')]);
  });

  it('a move, groups and notes are no difference, nor is the order of a setting\'s keys', () => {
    const a: GraphDoc = { nodes: [node('m', 'map', { mapping: { a: '/a', b: '/b' } }, 0)], edges: [] };
    const b: GraphDoc = {
      nodes: [node('m', 'map', { mapping: { b: '/b', a: '/a' } }, 400)], edges: [],
      groups: [{ id: 'g', label: 'x', nodes: ['m'] }], notes: [{ id: 'n', text: 'y', x: 0, y: 0 }],
    };
    expect(Object.values(diffGraphs(a, b)).flat()).toEqual([]);
  });

  it('reports a setting removed and a type changed', () => {
    const d = diffGraphs({ nodes: [node('x', 'wait', { minutes: 5 })], edges: [] }, { nodes: [node('x', 'webhook')], edges: [] });
    expect(d.changed[0].typeBefore).toBe('wait');
    expect(d.changed[0].settings).toEqual([{ key: 'minutes', before: 5, after: undefined }]);
  });
});

describe('defaultBase', () => {
  it('takes the version before this one, else any other', () => {
    const all = [summary('v1', 1), summary('v2', 2), summary('v3', 3)];
    expect([defaultBase(all, 'v2')?.id, defaultBase(all, 'v1')?.id, defaultBase([summary('v1', 1)], 'v1')]).toEqual(['v1', 'v3', null]);
  });
});

describe('comparing a version', () => {
  const VERSIONS = [summary('v0', 1), summary('v1', 2), summary('v2', 3, 'draft')];

  async function open(before: GraphDoc, now: GraphDoc, versions = VERSIONS, more: Record<string, unknown> = {}) {
    const page = adminPage('/api/v1/workflow/', { 'definitions/d1/versions/v1': { id: 'v1', graph: before }, 'definitions/d1/versions/v0': { id: 'v0', graph: now }, ...more }, { providers: [FlowLists] });
    const drawn = await openInTest(VersionDiffComponent, { definitionId: 'd1', versionId: 'v2', versions, doc: now });
    return { ...page, ...drawn, rows: () => [...drawn.page.querySelectorAll('[data-what]')].map(row => `${row.getAttribute('data-what')}: ${[...row.querySelectorAll('.row-text > span')].map(line => line.textContent).join(' | ')}`) };
  }

  it('is with the version before it, or with any other one that is chosen', async () => {
    const page = await open(OLD, NEW);
    expect([...page.page.querySelectorAll<HTMLOptionElement>('[data-testid="compare-with"] option')].map(one => [one.value, one.selected])).toEqual([['v1', true], ['v0', false]]);
    // The new step's own lines are no news of their own.
    expect(page.rows()).toEqual([
      'added: flowWords.named Join all', 'removed: Wait',
      'changed: flowWords.named Webhook b.test | flowDesigner.diff.turned Url https://a.test https://b.test',
    ]);
    await page.type('[data-testid="compare-with"]', 'v0', 'change');
    expect([page.rows(), page.text('[data-testid="compare-rows"]')]).toEqual([[], 'flowDesigner.diff.same']);
  });

  it('says in words what was set differently, and which lines are other ones', async () => {
    const [before, now] = [
      { nodes: [node('c', 'condition', { field: 'status', op: 'eq', value: 'new' }), node('w', 'wait', { delay_seconds: 3600 }), node('m', 'map', { mapping: { name: '/a', city: '/city' } })], edges: [edge('c', 'true', 'w', 'in')] },
      { nodes: [node('c', 'condition', { field: 'status', op: 'neq', value: 'new' }), node('w', 'wait', { delay_seconds: 7200, business_time: true }), node('m', 'map', { mapping: { name: '/b', city: '/city' } })], edges: [edge('c', 'false', 'w', 'in')] },
    ];
    const page = await open(before, now);
    const [op, wait, map, added, removed] = page.rows();
    expect(op).toContain('flowDesigner.diff.turned Op eq neq');
    expect(wait).toContain('flowDesigner.diff.set Business time  ui.yes | flowDesigner.diff.turned Delay seconds 1 hr 2 hrs');
    expect(map).toContain('flowDesigner.diff.turned flowWords.named Mapping Name A B');
    expect([added, removed]).toEqual([expect.stringMatching(/^lineAdded: .*\| flowWords\.ways\.false$/), expect.stringMatching(/^lineRemoved: .*\| flowWords\.ways\.true$/)]);
  });

  it('shows the version chosen last, whichever answer comes first', async () => {
    const page = await open(OLD, NEW);
    const [slow, fast] = [new Subject<unknown>(), new Subject<unknown>()];
    vi.spyOn(page.api, 'get').mockReturnValueOnce(fast).mockReturnValueOnce(slow);
    await page.type('[data-testid="compare-with"]', 'v0', 'change');
    await page.type('[data-testid="compare-with"]', 'v1', 'change');
    slow.next({ id: 'v1', graph: OLD });
    fast.next({ id: 'v0', graph: NEW });
    await page.settle();
    expect(page.rows()).toHaveLength(3);
  });

  it('names what was chosen from a list, and reads no other list', async () => {
    const flow = (name: string) => ({ nodes: [node('s', 'sub_workflow', { definition_logicalname: name })], edges: [] });
    const page = await open(flow('a'), flow('b'), VERSIONS, { definitions: [{ id: 'f1', logicalname: 'a', name: 'Welcome' }, { id: 'f2', logicalname: 'b', name: 'Farewell' }] });
    expect(page.rows()).toEqual([expect.stringMatching(/flowDesigner\.diff\.turned Definition logicalname Welcome Farewell$/)]);
    expect(page.asked.map(([path]) => path)).toEqual(['definitions/d1/versions/v1', 'definitions']);
  });

  // negative
  it('says so when there is nothing to compare with', async () => {
    const page = await open(OLD, NEW, [summary('v2', 1, 'draft')]);
    expect([page.has('[data-testid="compare-only"]'), page.asked.length]).toEqual([true, 0]);
  });

  // negative
  it('says so when the other version cannot be read, and asks again', async () => {
    const page = await open(OLD, NEW, [summary('v9', 1), summary('v2', 2, 'draft')]);
    expect(page.text('base-message')).toContain('words for the error');
    page.all['definitions/d1/versions/v9'] = { id: 'v9', graph: OLD };
    await page.press('base-message button');
    expect(page.rows()).toHaveLength(3);
  });
});
