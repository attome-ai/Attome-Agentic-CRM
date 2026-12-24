import { TestBed } from '@angular/core/testing';
import { edgeKey } from '@attome/xrm/canvas';
import { beforeEach, describe, expect, it } from 'vitest';

import { adminPage } from '../testing/admin';
import { FlowWords } from './flow-words';
import { NODE_TYPES } from './services/workflow-admin.service';

describe('FlowWords', () => {
  let words: FlowWords;
  beforeEach(() => {
    adminPage('/none', {});
    words = TestBed.inject(FlowWords);
  });

  it('says what a step does and what it is about', () => {
    expect(words.name({ type: 'wait' })).toBe('workflowNodeType.wait');
    expect(words.name({ type: 'create_record', config: { entity: 'lead' } })).toMatch(/^flowWords\.named .*workflowNodeType\.create_record/);
    expect(words.about({ entity_logicalname: 'lead' })).toMatch(/lead/i);
    expect(words.about({ definition_logicalname: 'lead-approval' })).toBe('Lead approval');
    expect(words.about({ handler: 'marketing.send_email' })).toBe('Send email');
    expect(words.about({ delay_seconds: 60 })).toBe('');
  });

  it('writes a state it does not know as it is, without underscores', () => {
    expect([words.run('failed'), words.runTone('failed')]).toEqual(['flowWords.runs.failed', 'danger']);
    expect([words.run('rolled_back'), words.runTone('rolled_back')]).toEqual(['Rolled back', 'neutral']);
    expect([words.step('succeeded'), words.stepTone('succeeded')]).toEqual(['flowWords.steps.succeeded', 'good']);
    expect(words.type('teleport')).toBe('Teleport');
  });

  it('gives a time in the unit that fits it', () => {
    expect(words.took(140)).toBe('140 ms');
    expect(words.took(2450)).toBe('2.5 secs');
    expect(words.took(3 * 3_600_000)).toBe('3 hrs');
  });

  it('draws connections as dots and names only the lines that mean something', () => {
    const drawn = words.drawn();
    expect(drawn).toHaveLength(NODE_TYPES.length);
    expect(drawn.every(kind => [...kind.inputs, ...kind.outputs].every(port => !!port.title))).toBe(true);
    const yes = { from_node: 'a', from_port: 'true', to_node: 'b', to_port: 'in' };
    const next = { from_node: 'b', from_port: 'out', to_node: 'c', to_port: 'in' };
    expect(words.ways({ nodes: [], edges: [yes, next] })).toEqual({ [edgeKey(yes)]: 'flowWords.ways.true' });
  });
});
