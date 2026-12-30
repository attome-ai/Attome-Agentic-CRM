import { TestBed } from '@angular/core/testing';
import type { GraphDoc } from '@attome/xrm/canvas';
import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { FlowWords } from '../flow-words';
import { StepInputsComponent } from './step-inputs.component';

const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, config, ports: { x: 0, y: 0 } });
const FLOW: GraphDoc = {
  nodes: [node('t', 'trigger', { trigger_type: 'create', entity_logicalname: 'lead' }), node('my step', 'condition'), node('put', 'map', { mapping: { name: '/a' } }), node('change', 'update_record', { entity: 'lead' })],
  edges: [{ from_node: 't', from_port: 'out', to_node: 'my step', to_port: 'value' }, { from_node: 'my step', from_port: 'true', to_node: 'change', to_port: 'record_id' }],
};

describe('what comes into a step', () => {
  async function open(id: string) {
    adminPage('/none', {});
    const words = TestBed.inject(FlowWords);
    const page = await openInTest(StepInputsComponent, { doc: FLOW, kinds: words.kinds(), names: words.names(FLOW), node: id });
    const heard = { connect: vi.fn(), disconnect: vi.fn(), picked: vi.fn() };
    for (const what of ['connect', 'disconnect', 'picked'] as const) page.fixture.componentInstance[what].subscribe(heard[what]);
    return { ...page, ...heard };
  }

  it('is said for each thing it takes, with the way it comes', async () => {
    const page = await open('change');
    expect([...page.page.querySelectorAll('[data-input]')].map(one => one.getAttribute('data-input'))).toEqual(['record_id', 'data']);
    expect(page.text('[data-input="record_id"] .chip')).toBe('flowWords.named Condition flowWords.ways.true');
    // What a condition passes on is what came into it.
    expect(page.text('[data-input="record_id"] .hint')).toMatch(/^flowDesigner\.holds Record id, Operation/);
    await page.press('[data-from="my step"]');
    expect(page.picked).toHaveBeenCalledWith('my step');
    await page.press('[data-input="record_id"] .chip-remove');
    expect(page.disconnect).toHaveBeenCalledWith(1);
  });

  it('can be taken from any step that runs before and gives the right thing', async () => {
    const page = await open('change');
    page.find('#comes-data').click();
    await page.settle();
    const offered = [...document.querySelectorAll('[role="option"]')].map(one => one.getAttribute('data-value'));
    expect(offered).toContain('put out');
    // negative: a step never takes from itself.
    expect(offered.some(value => value?.startsWith('change '))).toBe(false);
    await page.choose('#comes-data', 'my step false');
    expect(page.connect).toHaveBeenCalledWith({ from: { node: 'my step', port: 'false' }, to: { node: 'change', port: 'data' } });
  });
});
