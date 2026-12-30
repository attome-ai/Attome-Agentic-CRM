import { TestBed } from '@angular/core/testing';
import type { GraphDoc } from '@attome/xrm/canvas';
import { beforeEach, describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { FlowWords } from '../flow-words';
import { FlowLists } from './flow-lists';
import { FlowProblems } from './flow-problems';

const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, config, ports: { x: 0, y: 0 } });
const edge = (from_node: string, from_port: string, to_node: string, to_port: string) => ({ from_node, from_port, to_node, to_port });
const MAIL = { key: 'marketing.send_email', module: 'marketing', available: true, licensed: true, config_schema: { properties: { design_id: { type: 'string' } }, required: ['design_id'] } };

describe('what is wrong with a flow', () => {
  let problems: (doc: GraphDoc) => string[];

  beforeEach(() => {
    adminPage('/api/v1/', { 'workflow/step-handlers': { items: [MAIL] } }, { providers: [FlowLists, FlowProblems] });
    TestBed.inject(FlowLists).apps.need();
    const kinds = TestBed.inject(FlowWords).kinds();
    problems = doc => TestBed.inject(FlowProblems).of(doc, kinds).map(({ step, level, words }) => `${step} ${level}: ${words.trim()}`);
  });

  it('is nothing when it can run', () => {
    expect(problems({ nodes: [node('t', 'trigger'), node('w', 'wait', { delay_seconds: 60 })], edges: [edge('t', 'out', 'w', 'in')] })).toEqual([]);
  });

  it('is said in words: what keeps it from being published, and what a step would fail for', () => {
    expect(problems({ nodes: [], edges: [] })).toEqual(['null error: flowDesigner.problem.empty']);
    expect(problems({
      nodes: [node('t', 'trigger', { trigger_type: 'update' }), node('make', 'create_record', { entity: 'lead' }), node('change', 'update_record', {})],
      edges: [edge('t', 'out', 'change', 'record_id'), edge('t', 'out', 'make', 'data'), edge('make', 'record', 'change', 'data')],
    })).toEqual([
      expect.stringMatching(/^change error: graphCanvas\.refuse\.type/),
      't warning: flowDesigner.problem.missing Entity logicalname', 'change warning: flowDesigner.problem.missing Entity',
    ]);
  });

  it('names what does not come in by the name it has on the step', () => {
    expect(problems({ nodes: [node('t', 'trigger'), node('c', 'condition', { field: 'status' })], edges: [] })).toContain('c error: flowDesigner.problem.required flowWords.comesIn');
  });

  // What publishing refuses for a missing setting is not said a second time.
  it('is said once', () => {
    const said = problems({ nodes: [node('t', 'trigger'), node('s', 'connector')], edges: [edge('t', 'out', 's', 'params')] });
    expect(said).toEqual(['s error: flowDesigner.problem.connector']);
  });

  it('is also a step of an app that is not there, or is not set up', () => {
    const doc = (handler: string, config?: object): GraphDoc => ({ nodes: [node('t', 'trigger'), node('m', 'module_step', { handler, ...(config ? { config } : {}) })], edges: [edge('t', 'out', 'm', 'input')] });
    expect(problems(doc('sales.gone'))).toEqual(['m warning: flowDesigner.problem.appMissing sales.gone']);
    expect(problems(doc(MAIL.key))).toEqual(['m warning: flowDesigner.problem.missing Design id']);
    expect(problems(doc(MAIL.key, { design_id: 'd-1' }))).toEqual([]);
  });
});
