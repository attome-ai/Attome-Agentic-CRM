import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { type GraphDoc, GraphCanvasComponent, edgeKey } from '@attome/xrm/canvas';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { FlowWords } from '../flow-words';
import { FlowLists } from './flow-lists';
import { FlowSettingsComponent } from './flow-settings.component';

const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, config, ports: { x: 0, y: 0 } });
const FLOW: GraphDoc = {
  nodes: [
    node('t', 'trigger', { trigger_type: 'update', entity_logicalname: 'lead', attributes: ['status'] }), node('c', 'condition', { field: 'operation', op: 'eq', value: 'update', note: 'kept' }),
    node('w', 'wait', { delay_seconds: 3600 }), node('m', 'module_step', { handler: 'marketing.list_add' }),
  ],
  edges: [
    { from_node: 't', from_port: 'out', to_node: 'c', to_port: 'value' }, { from_node: 'c', from_port: 'true', to_node: 'w', to_port: 'in' }, { from_node: 'w', from_port: 'out', to_node: 'm', to_port: 'input' },
  ],
};
const APPS = { 'workflow/step-handlers': { items: [{ key: 'marketing.list_add', module: 'marketing', available: true, licensed: true, config_schema: { properties: { note: { type: 'string' } }, required: ['note'] } }] } };

/** The drawing and the settings beside it, as the page has them. */
@Component({
  selector: 'xrm-test-designer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FlowSettingsComponent, GraphCanvasComponent],
  providers: [FlowLists],
  template: `
    <xrm-graph-canvas #drawing [doc]="doc()" [kinds]="kinds" [readonly]="readonly()" (changed)="now.set($event)" />
    <xrm-flow-settings [canvas]="drawing" [doc]="now()" [kinds]="kinds" [names]="names()" [problems]="problems()" [readonly]="readonly()" />
  `,
})
class DesignerHostComponent {
  private readonly words = inject(FlowWords);
  readonly doc = input.required<GraphDoc>();
  readonly problems = input<string[]>([]);
  readonly readonly = input(false);
  readonly now = linkedSignal(() => this.doc());
  readonly kinds = this.words.kinds();
  readonly names = computed(() => this.words.names(this.now()));
  constructor() { inject(FlowLists).apps.need(); }
}

describe('the settings of what is chosen in a flow', () => {
  async function open(inputs: Record<string, unknown> = {}) {
    adminPage('/api/v1/', APPS);
    const page = await openInTest(DesignerHostComponent, { doc: FLOW, ...inputs });
    const canvas = page.part(GraphCanvasComponent);
    const choose = async (...ids: string[]) => { ids.forEach((id, at) => canvas.selectNode(id, at ? new MouseEvent('click', { ctrlKey: true }) : undefined)); await page.settle(); };
    const now = () => page.fixture.componentInstance.now();
    return {
      ...page, pick: page.choose, canvas, choose, now, config: (id: string) => now().nodes.find(one => one.id === id)?.config, lines: () => now().edges.map(edgeKey),
      settings: () => [...page.page.querySelectorAll('[data-setting]')].map(one => one.getAttribute('data-setting')),
    };
  }

  it('are asked for one by one, and typing is one step to undo', async () => {
    const page = await open({ problems: ['Something is missing.'] });
    await page.choose('w');
    expect([page.text('[data-testid="flow-step"] h2'), page.text('[data-testid="flow-step-problems"]')]).toEqual(['Wait', 'Something is missing.']);
    expect(page.settings()).toEqual(['delay_seconds', 'relative_to', 'business_time', 'resume_at']);
    await page.type('#step-delay_seconds', '2');
    await page.type('#step-delay_seconds', '24');
    expect(page.config('w')).toEqual({ delay_seconds: 86_400 });
    page.canvas.undo();
    await page.settle();
    expect(page.config('w')).toEqual({ delay_seconds: 3600 });
  });

  it('take with them what is no longer asked for', async () => {
    const page = await open();
    await page.choose('t');
    expect(page.settings()).toEqual(['trigger_type', 'entity_logicalname', 'attributes', 'expression', 'condition']);
    await page.type('#step-trigger_type', 'create', 'change');
    expect(page.config('t')).toEqual({ trigger_type: 'create', entity_logicalname: 'lead' });
    page.part(TypePickerComponent).value.set('account');
    await page.settle();
    expect(page.config('t')).toEqual({ trigger_type: 'create', entity_logicalname: 'account' });
  });

  it('of a condition compare one value or follow a rule', async () => {
    const page = await open();
    await page.choose('c');
    expect(page.settings()).toEqual(['field', 'op', 'value']);
    await page.press('[data-how="rule"]');
    expect([page.settings(), page.config('c')]).toEqual([['expression'], { note: 'kept', expression: '' }]);
    await page.type('#step-expression', 'operation = "update"');
    await page.type('#step-expression', '');
    // Without a rule yet it still follows one.
    expect([page.settings(), page.config('c')]).toEqual([['expression'], { note: 'kept', expression: '' }]);
    await page.press('[data-how="compare"]');
    expect(page.config('c')).toEqual({ note: 'kept' });
  });

  it('of a step that an app brings are the ones that app asks for', async () => {
    const page = await open();
    await page.choose('m');
    expect(page.settings()).toEqual(['note', 'retry_after_seconds']);
    await page.type('#step-note', 'hot');
    expect(page.config('m')).toEqual({ handler: 'marketing.list_add', config: { note: 'hot' } });
  });

  it('say what comes in, and change it', async () => {
    const page = await open();
    await page.choose('w');
    await page.press('[data-input="in"] .chip-remove');
    expect(page.lines()).not.toContain('c:true>w:in');
    await page.pick('#comes-in', 'c false');
    expect(page.lines()).toContain('c:false>w:in');
  });

  it('can be written as they are stored', async () => {
    const page = await open();
    await page.choose('w');
    await page.type('[data-testid="flow-json"]', '{ "delay_seconds": ', 'change');
    expect([page.has('[data-testid="flow-technical"] .field-error'), page.config('w')]).toEqual([true, { delay_seconds: 3600 }]);
    // Another step has nothing to do with it.
    await page.choose('c');
    expect(page.has('[data-testid="flow-technical"] .field-error')).toBe(false);
    await page.type('[data-testid="flow-json"]', '{ "field": "status" }', 'change');
    expect(page.config('c')).toEqual({ field: 'status' });
    // negative: a list is no settings.
    await page.type('[data-testid="flow-json"]', '[1]', 'change');
    expect([page.has('[data-testid="flow-technical"] .field-error'), page.config('c')]).toEqual([true, { field: 'status' }]);
  });

  it('of a line say where it goes and when', async () => {
    const page = await open();
    page.canvas.selectEdge(1, new MouseEvent('click'));
    await page.settle();
    expect(page.text('[data-testid="flow-line"]')).toMatch(/flowWords\.named Condition .*flowWords\.ways\.true.*Wait/);
    await page.press('[data-testid="flow-remove"]');
    expect(page.lines()).toEqual(['t:out>c:value', 'w:out>m:input']);
  });

  it('of several steps let them go together, and those of a group its name', async () => {
    const page = await open({ doc: { ...FLOW, groups: [{ id: 'g', label: 'Later', nodes: ['w', 'm'] }] } });
    page.canvas.selectedGroup.set('g');
    await page.settle();
    await page.type('[data-testid="flow-group"]', 'After a day');
    expect(page.now().groups?.[0].label).toBe('After a day');
    await page.press('[data-testid="flow-ungroup"]');
    expect(page.now().groups ?? []).toEqual([]);
    await page.choose('w', 'm');
    expect(page.text('xrm-flow-settings h2')).toBe('flowDesigner.several 2 2');
    await page.press('[data-testid="flow-remove"]');
    expect(page.now().nodes.map(one => one.id)).toEqual(['t', 'c']);
  });

  // negative
  it('are only read in a published version', async () => {
    const page = await open({ readonly: true });
    await page.choose('w');
    expect([page.find<HTMLFieldSetElement>('fieldset').disabled, page.has('[data-testid="flow-remove"]'), page.find<HTMLTextAreaElement>('[data-testid="flow-json"]').readOnly]).toEqual([true, false, true]);
  });
});
