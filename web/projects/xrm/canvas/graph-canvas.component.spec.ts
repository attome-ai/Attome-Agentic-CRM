import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../testing/page';
import { pageProviders } from '../testing/page-providers';
import { type GraphDoc, type GraphNodeKind, edgeKey } from './graph';
import { GraphCanvasComponent } from './graph-canvas.component';

const KINDS: GraphNodeKind[] = [
  { type: 'start', label: 'Start', isEntry: true, inputs: [], outputs: [{ name: 'out', portType: 'any', title: 'Goes on' }] },
  { type: 'add', label: 'Add a record', inputs: [{ name: 'data', portType: 'json', required: true, title: 'The values' }], outputs: [{ name: 'record', portType: 'record_id' }], errorTitle: 'When it fails' },
  { type: 'change', label: 'Change a record', inputs: [{ name: 'record_id', portType: 'record_id', required: true }, { name: 'data', portType: 'json', required: true, label: 'Values' }], outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'sub_workflow', label: 'Another flow', inputs: [{ name: 'input', portType: 'json' }], outputs: [{ name: 'output', portType: 'json' }] },
];
const FLOW: GraphDoc = {
  nodes: [{ id: 's', type: 'start', ports: { x: 40, y: 40 } }, { id: 'a', type: 'add', ports: { x: 320, y: 40 } }, { id: 'c', type: 'change', ports: { x: 600, y: 40 } }],
  edges: [{ from_node: 's', from_port: 'out', to_node: 'a', to_port: 'data' }],
};

/** A pointer event, as a mouse event where the test DOM has none. */
const pointer = (type: string, init: MouseEventInit = {}): Event => new ((globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent)(type, { bubbles: true, button: 0, ...init });

describe('the drawing of a flow', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: pageProviders({}) }));

  async function draw(inputs: Record<string, unknown> = {}) {
    const page = await openInTest(GraphCanvasComponent, { doc: FLOW, kinds: KINDS, ...inputs });
    const canvas = page.fixture.componentInstance;
    const changed = vi.fn();
    canvas.changed.subscribe(changed);
    const port = (node: string, side: 'in' | 'out', name: string) => page.find<HTMLButtonElement>(`[data-node="${node}"] [data-testid="graph-port-${side}"][data-port="${name}"]`);
    const send = async (target: HTMLElement, event: Event) => { target.dispatchEvent(event); await page.settle(); };
    return {
      ...page, canvas, changed, port, send,
      key: (key: string, more: KeyboardEventInit = {}) => send(page.find('[data-testid="graph-surface"]'), new KeyboardEvent('keydown', { key, bubbles: true, ...more })),
      says: () => page.text('[data-testid="graph-status"]'),
      lines: () => canvas.stack().doc().edges.map(edgeKey),
      steps: () => canvas.stack().doc().nodes.map(node => node.id),
    };
  }

  it('shows each step with its ways in and out, and what it is told about them', async () => {
    const page = await draw({
      wordsOf: (node: { id: string }) => ({ name: `Step ${node.id}`, about: node.id === 'a' ? 'Lead' : '', icon: 'las la-plus' }), nodeMarks: { a: [{ tone: 'problem', note: 'Something is missing.' }] },
      litEdges: [edgeKey(FLOW.edges[0])], edgeNames: { [edgeKey(FLOW.edges[0])]: 'Yes' },
    });
    expect(page.find('[data-node="a"]').getAttribute('aria-label')).toBe('Step a, Lead. Something is missing.');
    expect(page.text('[data-node="a"] [data-testid="graph-mark"]')).toBe('!');
    // A way in says what comes in there; a word stands beside it only where there are several.
    expect([page.port('a', 'in', 'data').getAttribute('aria-label'), page.port('a', 'out', 'on_error').getAttribute('aria-label')]).toEqual(['The values', 'When it fails']);
    expect([page.port('a', 'in', 'data').textContent, page.port('c', 'in', 'data').textContent]).toEqual(['', 'Values']);
    expect(page.page.querySelectorAll('.gc-wire--lit')).toHaveLength(1);
    expect(page.text('[data-testid="graph-wire-name"]')).toBe('Yes');
  });

  it('shows while a line is pulled where it can go, and why not', async () => {
    const page = await draw();
    await page.send(page.port('a', 'out', 'record'), pointer('pointerdown'));
    expect([page.port('c', 'in', 'record_id'), page.port('c', 'in', 'data')].map(one => one.className)).toEqual([expect.stringContaining('gc-port--ok'), expect.stringContaining('gc-port--no')]);
    await page.send(page.port('c', 'in', 'data'), pointer('pointerenter', { bubbles: false }));
    expect(page.says()).toContain('graphCanvas.refuse.type');
    // Let go there: no line, and the reason stays to be read.
    await page.send(page.port('c', 'in', 'data'), pointer('pointerup'));
    await page.send(page.port('c', 'in', 'data'), pointer('pointerleave', { bubbles: false }));
    expect([page.lines().length, page.says()]).toEqual([1, expect.stringContaining('graphCanvas.refuse.type')]);
    await page.send(page.port('a', 'out', 'record'), pointer('pointerdown'));
    await page.send(page.port('c', 'in', 'record_id'), pointer('pointerup'));
    expect([page.lines(), page.says()]).toEqual([['s:out>a:data', 'a:record>c:record_id'], '']);
  });

  it('connects from the keyboard: one way out, then a way in', async () => {
    const page = await draw();
    const press = (target: HTMLElement) => page.send(target, new MouseEvent('click', { bubbles: true, detail: 0 }));
    await press(page.port('a', 'out', 'record'));
    expect(page.port('a', 'out', 'record').className).toContain('gc-port--armed');
    expect(page.says()).toBe('graphCanvas.connectingOrNew');
    await page.key('Escape');
    expect(page.canvas.pending()).toBeNull();
    await press(page.port('a', 'out', 'record'));
    await press(page.port('c', 'in', 'record_id'));
    expect(page.lines()).toContain('a:record>c:record_id');
  });

  it('puts a new step behind the pressed way out, and chooses it', async () => {
    const page = await draw();
    await page.send(page.port('a', 'out', 'record'), pointer('pointerdown'));
    expect(page.canvas.insert({ type: 'change', config: { entity: 'lead' } })).toBe(true);
    await page.settle();
    expect(page.canvas.selectedNodes()).toEqual(['change_1']);
    expect(page.lines()).toContain('a:record>change_1:record_id');
    expect(page.canvas.stack().doc().nodes.at(-1)?.config).toEqual({ entity: 'lead' });
    // One step to take back.
    page.canvas.undo();
    expect(page.steps()).toEqual(['s', 'a', 'c']);
    // negative: what does not fit there goes nowhere.
    await page.send(page.port('a', 'out', 'record'), pointer('pointerdown'));
    expect(page.canvas.insert({ type: 'add' })).toBe(false);
    await page.settle();
    expect(page.says()).toContain('graphCanvas.refuse.type');
  });

  it('takes a step that is dropped on a line, or beside them', async () => {
    const page = await draw();
    const over = async (target: HTMLElement) => { await page.send(target, new Event('dragover', { bubbles: true, cancelable: true })); await page.send(target, new MouseEvent('drop', { bubbles: true, cancelable: true })); };
    page.canvas.dragNew({ type: 'sub_workflow' });
    await over(page.find('[data-line="0"]'));
    expect(page.lines()).toEqual(['s:out>sub_workflow_1:input', 'sub_workflow_1:output>a:data']);
    page.canvas.dragNew({ type: 'start' });
    await over(page.find('[data-testid="graph-surface"]'));
    expect([page.steps().at(-1), page.lines().length]).toEqual(['start_1', 2]);
    // negative: something else that is dragged here is none of its business.
    await over(page.find('[data-testid="graph-surface"]'));
    expect(page.steps()).toHaveLength(5);
  });

  it('moves with the arrows what is chosen, and Delete closes the gap', async () => {
    const page = await draw({ doc: { ...FLOW, edges: [...FLOW.edges, { from_node: 'a', from_port: 'on_error', to_node: 'c', to_port: 'data' }] } });
    const at = (id: string) => { const { x, y } = page.canvas.stack().doc().nodes.find(node => node.id === id)!.ports; return [x, y]; };
    page.canvas.selectNode('a');
    page.canvas.selectNode('c', new MouseEvent('click', { ctrlKey: true }));
    await page.key('ArrowDown');
    await page.key('ArrowRight', { altKey: true });
    expect([at('s'), at('a'), at('c')]).toEqual([[40, 40], [384, 48], [664, 48]]);
    await page.key('z', { ctrlKey: true });
    expect(at('a')).toEqual([320, 48]);
    page.canvas.selectNode('a');
    await page.key('Delete');
    // `c` came after it by its error way, so nothing leads there now.
    expect([page.steps(), page.lines(), page.canvas.selectedNodes()]).toEqual([['s', 'c'], [], []]);
    await page.key('y', { ctrlKey: true });
    expect(page.steps()).toEqual(['s', 'c']);
  });

  it('frames steps as a group with a name, and keeps notes', async () => {
    const page = await draw();
    page.canvas.selectNode('s');
    page.canvas.selectNode('a', new MouseEvent('click', { metaKey: true }));
    await page.settle();
    await page.press('[data-testid="graph-group"]');
    expect(page.canvas.group()).toEqual({ id: 'group_1', label: 'graphCanvas.groupN 1', nodes: ['s', 'a'] });
    page.canvas.renameGroup('Fir', true);
    page.canvas.renameGroup('First', true);
    page.canvas.undo();
    expect(page.canvas.group()?.label).toBe('graphCanvas.groupN 1');
    page.canvas.ungroup();
    await page.settle();
    expect([page.has('[data-testid="graph-group-frame"]'), page.steps().length]).toEqual([false, 3]);
    await page.press('[data-testid="graph-note"]');
    await page.type('[data-testid="graph-note-text"]', 'تأكد من البريد', 'change');
    expect(page.canvas.stack().doc().notes).toEqual([expect.objectContaining({ id: 'note_1', text: 'تأكد من البريد' })]);
    await page.press('[data-testid="graph-note-remove"]');
    expect(page.canvas.stack().doc().notes).toEqual([]);
  });

  it('opens the flow that a step runs, and a line by its name', async () => {
    const doc = { nodes: [...FLOW.nodes, { id: 'f', type: 'sub_workflow', ports: { x: 0, y: 400 } }], edges: FLOW.edges };
    const page = await draw({ doc, edgeNames: { [edgeKey(FLOW.edges[0])]: 'Yes' } });
    const [flow, name] = [vi.fn(), vi.fn()];
    page.canvas.openSubflow.subscribe(flow);
    page.canvas.edgeOpened.subscribe(name);
    await page.press('[data-testid="graph-open-subflow"]');
    await page.press('[data-testid="graph-wire-name"]');
    expect(flow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'f' }));
    expect(name).toHaveBeenCalledExactlyOnceWith('s:out>a:data');
    expect(page.canvas.selectedEdge()).toBe(0);
  });

  it('gets smaller and larger in steps', async () => {
    const page = await draw();
    await page.press('[data-zoom="out"]');
    expect([page.canvas.zoom(), page.text('[data-zoom="full"]')]).toEqual([0.9, '90%']);
    for (let i = 0; i < 9; i++) if (!page.find<HTMLButtonElement>('[data-zoom="out"]').disabled) await page.press('[data-zoom="out"]');
    expect(page.canvas.zoom()).toBe(0.25);
    await page.press('[data-zoom="full"]');
    await page.press('[data-zoom="in"]');
    expect(page.canvas.zoom()).toBe(1.25);
  });

  // negative: a flow that is only looked at.
  it('changes nothing when it is only shown', async () => {
    const page = await draw({ readonly: true });
    expect([page.has('[data-testid="graph-undo"]'), page.has('[data-testid="graph-note"]'), page.port('a', 'out', 'record').disabled]).toEqual([false, false, true]);
    page.canvas.selectNode('a');
    await page.key('Delete');
    await page.key('ArrowDown');
    expect(page.canvas.insert({ type: 'start' })).toBe(false);
    expect(page.changed).not.toHaveBeenCalled();
    // It can still be looked at closer.
    expect(page.has('[data-zoom="in"]')).toBe(true);
  });

  it('of a state model changes only its lines', async () => {
    const page = await draw({ edgesOnly: true });
    page.canvas.selectNode('a');
    await page.key('Delete');
    expect([page.steps().length, page.has('[data-testid="graph-group"]'), page.has('[data-testid="graph-undo"]')]).toEqual([3, false, true]);
    page.canvas.selectEdge(0, new Event('click'));
    await page.key('Delete');
    expect(page.lines()).toEqual([]);
  });
});
