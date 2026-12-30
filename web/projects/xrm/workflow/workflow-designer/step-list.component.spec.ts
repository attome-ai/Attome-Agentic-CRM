import { TestBed } from '@angular/core/testing';
import type { GraphDoc } from '@attome/xrm/canvas';
import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { FlowWords } from '../flow-words';
import { StepListComponent } from './step-list.component';

const node = (id: string, type: string) => ({ id, type, ports: { x: 0, y: 0 } });
// Drawn from the last step to the first.
const FLOW: GraphDoc = {
  nodes: [node('no', 'wait'), node('yes', 'webhook'), node('ask', 'condition'), node('t', 'trigger')],
  edges: [{ from_node: 't', from_port: 'out', to_node: 'ask', to_port: 'value' }, { from_node: 'ask', from_port: 'true', to_node: 'yes', to_port: 'body' }, { from_node: 'ask', from_port: 'false', to_node: 'no', to_port: 'in' }],
};

describe('a flow as a list of its steps', () => {
  it('is in the order they run, each with what follows and what is wrong there', async () => {
    adminPage('/none', {});
    const page = await openInTest(StepListComponent, { doc: FLOW, names: TestBed.inject(FlowWords).names(FLOW), chosen: 'ask', marks: { no: [{ tone: 'problem', note: 'It waits for nothing.' }], yes: [{ tone: 'ran', note: 'Done' }] } });
    const picked = vi.fn();
    page.fixture.componentInstance.picked.subscribe(picked);
    expect([...page.page.querySelectorAll('[data-step]')].map(one => one.getAttribute('data-step'))).toEqual(['t', 'ask', 'no', 'yes']);
    expect(page.text('[data-step="ask"]')).toMatch(/^2\. Condition ?flowWords\.named flowWords\.ways\.true Webhook ?flowWords\.named flowWords\.ways\.false Wait$/);
    expect([page.find('[data-step="no"] [data-mark]').className, page.find('[data-step="yes"] [data-mark]').className]).toEqual(['field-error', 'muted']);
    expect(page.find('[data-step="ask"]').getAttribute('aria-current')).toBe('true');
    await page.press('[data-step="no"]');
    expect(picked).toHaveBeenCalledWith('no');
  });

  // negative
  it('says so when there is none', async () => {
    adminPage('/none', {});
    const page = await openInTest(StepListComponent, { doc: { nodes: [], edges: [] }, names: new Map() });
    expect(page.text('[data-testid="step-list"]')).toBe('flowDesigner.noSteps');
  });
});
