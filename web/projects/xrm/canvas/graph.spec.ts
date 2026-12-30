import { describe, expect, it } from 'vitest';

import { applyCommand } from './commands';
import {
  CARD, type GraphDoc, type GraphDocNode, type GraphNodeKind, type InsertAt, type PortRef, cardHeight, checkConnection, edgeKey, freePlace, inputFor, insertCommands, outputsOf, refusalText,
  removeNodesCommands, wirePath,
} from './graph';

const port = (spec: string) => { const [name, portType, needed] = spec.split(' '); return { name, portType, ...(needed ? { required: true } : {}) }; };
const kind = (type: string, inputs: string[], outputs: string[], more: Partial<GraphNodeKind> = {}): GraphNodeKind => ({ type, label: type, inputs: inputs.map(port), outputs: outputs.map(port), ...more });
const KINDS: GraphNodeKind[] = [
  kind('start', [], ['out any'], { isEntry: true }), kind('ask', ['value any needed'], ['yes any', 'no any']), kind('add', ['data json needed'], ['record record_id']),
  kind('change', ['record_id record_id needed', 'data json needed'], ['record record_id']), kind('wait', ['in any'], ['out any']), kind('map', ['in any needed'], ['out json']),
];
const step = (id: string, type: string, x = 0, y = 0): GraphDocNode => ({ id, type, ports: { x, y } });
const line = (from: string, to: string) => { const [[a, out], [b, into]] = [from.split(':'), to.split(':')]; return { from_node: a, from_port: out, to_node: b, to_port: into }; };
const at = (text: string): PortRef => { const [node, name] = text.split(':'); return { node, port: name }; };

const FLOW: GraphDoc = {
  nodes: [step('s', 'start', 40, 40), step('m', 'map', 320, 40), step('a', 'add', 600, 40), step('w', 'wait', 880, 40)],
  edges: [line('s:out', 'm:in'), line('m:out', 'a:data'), line('a:record', 'w:in')],
};
const apply = (doc: GraphDoc, commands: ReturnType<typeof removeNodesCommands>): GraphDoc => commands.reduce((now, command) => applyCommand(now, command), doc);
const lines = (doc: GraphDoc): string[] => doc.edges.map(edgeKey);
const placeOf = (doc: GraphDoc, id: string) => doc.nodes.find(one => one.id === id)?.ports;

describe('a connection', () => {
  const check = (from: string, to: string, doc = FLOW, options = {}) => checkConnection(doc, KINDS, at(from), at(to), options)?.key ?? null;

  it('is made where the engine would take it', () => {
    expect(check('s:out', 'a:data')).toBeNull();
    // What a failed step hands on goes where any JSON goes.
    expect(check('m:on_error', 'a:data')).toBeNull();
  });

  // negative: every refusal of the engine's `graph::validate` that a line can cause.
  it('is refused with its reason', () => {
    expect(['m:out>m:in', 'm:gone>a:data', 's:on_error>a:data', 'm:out>s:in', 'm:out>a:gone', 'a:record>m:in', 's:out>m:in'].map(one => check(...one.split('>') as [string, string]))).toEqual([
      'graphCanvas.refuse.self', 'graphCanvas.refuse.noOutput', 'graphCanvas.refuse.noOutput', 'graphCanvas.refuse.entry', 'graphCanvas.refuse.noInput', 'graphCanvas.refuse.cycle', 'graphCanvas.refuse.duplicate',
    ]);
    // Where a record may go back to an earlier state, a circle is fine.
    expect(check('a:record', 'm:in', FLOW, { allowCycles: true })).toBeNull();
  });

  it('names what does not fit together', () => {
    const words = { translate: (key: string, params: Record<string, string> = {}) => [key, ...Object.values(params)].join(' ') };
    const refusal = checkConnection({ ...FLOW, nodes: [...FLOW.nodes, step('b', 'add')] }, KINDS, at('a:record'), at('b:data'));
    expect(refusal && refusalText(words, refusal)).toBe('graphCanvas.refuse.type graphCanvas.types.record_id graphCanvas.types.json');
    expect(refusalText(words, { key: 'graphCanvas.refuse.self' })).toBe('graphCanvas.refuse.self');
  });

  it('goes to the way in that is needed, before one that is not', () => {
    const two = kind('two', ['params json', 'body json needed'], []);
    expect([inputFor(two, 'json')?.name, inputFor(two, 'record_id'), inputFor(KINDS[0], 'any')]).toEqual(['body', undefined, undefined]);
    expect(outputsOf(KINDS[1]).map(one => one.name)).toEqual(['yes', 'no', 'on_error']);
    expect([outputsOf(KINDS[0]), outputsOf(undefined), outputsOf({ ...KINDS[1], noErrorPort: true })].map(all => all.length)).toEqual([1, 0, 2]);
  });
});

describe('a new step', () => {
  const put = (type: string, where: InsertAt, doc = FLOW) => {
    const { commands, refusal } = insertCommands(doc, KINDS, { id: 'new', type, config: {} }, where);
    return { doc: apply(doc, commands), refusal, count: commands.length };
  };

  it('goes behind a way out, connected to it', () => {
    const { doc } = put('add', { after: at('m:on_error') });
    expect(lines(doc)).toContain('m:on_error>new:data');
    // Beside the step, and clear of the one that stands there.
    expect(placeOf(doc, 'new')).toEqual({ x: 600, y: 176 });
  });

  it('does not go where it does not fit', () => {
    expect(put('add', { after: at('a:record') })).toEqual({ doc: FLOW, count: 0, refusal: { key: 'graphCanvas.refuse.type', types: { from: 'record_id', to: 'json' } } });
    expect(put('start', { after: at('s:out') })).toEqual({ doc: FLOW, count: 0, refusal: { key: 'graphCanvas.refuse.entry' } });
    expect(put('gone', null).count).toBe(0);
  });

  it('goes into a line, and what comes after makes room', () => {
    const { doc } = put('map', { line: 0 });
    expect(lines(doc)).toEqual(['m:out>a:data', 'a:record>w:in', 's:out>new:in', 'new:out>m:in']);
    expect([placeOf(doc, 'new'), placeOf(doc, 'm'), placeOf(doc, 'a'), placeOf(doc, 'w')]).toEqual([{ x: 320, y: 40 }, { x: 600, y: 40 }, { x: 880, y: 40 }, { x: 1160, y: 40 }]);
    // What it hands on does not fit the step that follows.
    expect(put('add', { line: 1 }).refusal?.key).toBe('graphCanvas.refuse.type');
  });

  it('goes after a step: at a way out that is free, else into its line, else as one more branch', () => {
    expect(lines(put('wait', { node: 'w' }).doc)).toContain('w:out>new:in');
    expect(lines(put('wait', { node: 's' }).doc)).toEqual(expect.arrayContaining(['s:out>new:in', 'new:out>m:in']));
    const branched = { ...FLOW, nodes: [...FLOW.nodes, step('w2', 'wait', 320, 300)], edges: [...FLOW.edges, line('s:out', 'w2:in')] };
    expect(lines(put('wait', { node: 's' }, branched).doc)).toEqual([...lines(branched), 's:out>new:in']);
  });

  it('stands beside the step when nothing fits, and says why', () => {
    const { doc, refusal } = put('add', { node: 'a' });
    expect(lines(doc)).toEqual(lines(FLOW));
    expect(refusal).toEqual({ key: 'graphCanvas.refuse.type', types: { from: 'record_id', to: 'json' } });
  });

  it('that starts the flow goes below everything, also when a step is chosen', () => {
    for (const where of [null, { node: 'm' }]) expect(placeOf(put('start', where).doc, 'new')).toEqual({ x: 40, y: 176 });
    expect(placeOf(put('start', null, { nodes: [], edges: [] }).doc, 'new')).toEqual({ x: 40, y: 40 });
  });

  it('is put down where there is room', () => {
    expect(placeOf(put('wait', { place: { x: 41, y: 50 } }).doc, 'new')).toEqual({ x: 40, y: 152 });
    expect(freePlace(FLOW, KINDS, 100, { x: 40, y: 400 })).toEqual({ x: 40, y: 400 });
  });
});

describe('a step that is taken away', () => {
  it('leaves its neighbours connected when these fit', () => {
    expect(lines(apply(FLOW, removeNodesCommands(FLOW, KINDS, ['m'])))).toEqual(['a:record>w:in', 's:out>a:data']);
    // Two that stood next to each other are one gap.
    expect(lines(apply(FLOW, removeNodesCommands(FLOW, KINDS, ['m', 'a'])))).toEqual(['s:out>w:in']);
    // What came after it by its error way does not come after the step before it.
    const failed = { ...FLOW, edges: [FLOW.edges[0], line('m:on_error', 'a:data')] };
    expect(lines(apply(failed, removeNodesCommands(failed, KINDS, ['m'])))).toEqual([]);
  });

  it('goes from its group, and the last one takes the group with it', () => {
    const doc = { ...FLOW, groups: [{ id: 'g1', label: 'One', nodes: ['m'] }, { id: 'g2', label: 'Two', nodes: ['m', 'a'] }] };
    expect(apply(doc, removeNodesCommands(doc, KINDS, ['m'])).groups).toEqual([{ id: 'g2', label: 'Two', nodes: ['a'] }]);
  });
});

it('a line that goes back runs below the cards', () => {
  expect(cardHeight(KINDS[1])).toBe(CARD.header + 2 * CARD.pad + 3 * CARD.row);
  const lowest = (path: string) => Math.max(...[...path.matchAll(/[\d.]+ ([\d.]+)/g)].map(match => Number(match[1])));
  expect(lowest(wirePath({ x: 500, y: 50 }, { x: 100, y: 60 }))).toBeGreaterThan(90);
  expect(lowest(wirePath({ x: 100, y: 50 }, { x: 500, y: 60 }))).toBe(60);
});
