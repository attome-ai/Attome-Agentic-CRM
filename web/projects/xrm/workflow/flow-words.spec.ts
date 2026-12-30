import { TestBed } from '@angular/core/testing';
import { type GraphDocNode, edgeKey } from '@attome/xrm/canvas';
import { beforeEach, describe, expect, it } from 'vitest';

import { adminPage } from '../testing/admin';
import { NODE_TYPES } from './flow-steps';
import { FlowWords, scheduleCode } from './flow-words';

describe('FlowWords', () => {
  let words: FlowWords;
  beforeEach(() => {
    adminPage('/none', {});
    words = TestBed.inject(FlowWords);
  });
  const about = (type: string, config: Record<string, unknown> = {}) => words.about({ type, config });

  it('says what a step does and what it is about', () => {
    expect([words.does({ type: 'wait' }), words.does({ type: 'module_step', config: { handler: 'marketing.send_email' } }), words.does({ type: 'teleport' })]).toEqual(['Wait', 'Send email', 'Teleport']);
    expect(words.name({ type: 'wait' })).toBe('Wait');
    expect(words.name({ type: 'create_record', config: { entity: 'lead' } })).toMatch(/^flowWords\.named Create record lead$/i);
    expect([about('trigger', { trigger_type: 'schedule', schedule: {} }), about('trigger', { trigger_type: 'update', entity_logicalname: 'lead' })]).toEqual(['flowWords.starts.schedule', expect.stringMatching(/^flowWords\.starts\.update lead$/i)]);
    expect([about('sub_workflow', { definition_logicalname: 'lead-approval' }), about('custom_action', { action: 'custom.check_vat' }), about('connector', { system: 'Zatca' })]).toEqual(['Lead approval', 'Check vat', 'Zatca']);
    expect([about('wait', { delay_seconds: 3 * 86_400 }), about('wait', { delay_seconds: 0 }), about('wait', { resume_at: '2026-12-31T08:00:00Z' })]).toEqual(['3 days', '', expect.stringContaining('31 Dec')]);
    expect(about('webhook', { url: 'https://hooks.example.test/x' })).toBe('hooks.example.test/x');
    expect(about('send_notification', { subject: 'تنبيه' })).toBe('تنبيه');
  });

  it('writes a condition as it is read', () => {
    expect(about('condition', { field: 'status', op: 'eq', value: 'in_progress' })).toBe('Status eq In progress');
    expect(about('condition', { field: 'record.amount', op: 'gt', value: 5000 })).toBe('Amount gt 5000');
    expect(about('condition', { field: 'approved', op: 'truthy', value: 'left over' })).toBe('Approved truthy');
    expect(about('condition', { expression: 'amount > 10' })).toBe('amount > 10');
    expect(about('condition')).toBe('');
  });

  it('writes out three names and no more', () => {
    expect(about('map', { mapping: { first_name: '/a', last_name: '/b' } })).toBe('First name and Last name');
    expect(about('route', { routes: ['a', 'b', 'c', 'd'] })).toBe('a, b and c …');
  });

  it('numbers steps that would be called the same', () => {
    const node = (id: string, type: string): GraphDocNode => ({ id, type, ports: { x: 0, y: 0 } });
    expect([...words.names({ nodes: [node('a', 'wait'), node('b', 'join'), node('c', 'wait')], edges: [] }).values()]).toEqual(['Wait', 'flowWords.named Join all', 'flowWords.numbered Wait 2']);
  });

  it('writes a state it does not know as it is, without underscores', () => {
    expect([words.run('failed'), words.runTone('failed')]).toEqual(['flowWords.runs.failed', 'danger']);
    expect([words.run('rolled_back'), words.runTone('rolled_back')]).toEqual(['Rolled back', 'neutral']);
    expect([words.step('succeeded'), words.stepTone('succeeded')]).toEqual(['flowWords.steps.succeeded', 'good']);
  });

  it('gives a time in the unit that fits it', () => {
    expect([140, 2450, 3 * 3_600_000].map(ms => words.took(ms))).toEqual(['140 ms', '2.5 secs', '3 hrs']);
    expect([words.span(7200), words.span(0), words.span('7200')]).toEqual(['2 hrs', '', '']);
  });

  it('names every way in and out, beside the dots only where there are several', () => {
    const [bare, labelled] = [words.kinds(), words.kinds(true)];
    expect(bare).toHaveLength(NODE_TYPES.length);
    expect(bare.every(kind => [...kind.inputs, ...kind.outputs].every(port => port.title && !port.label))).toBe(true);
    const labels = (type: string) => labelled.find(kind => kind.type === type)!.outputs.map(port => port.label);
    expect([labels('condition'), labels('wait')]).toEqual([['flowWords.ways.true', 'flowWords.ways.false'], [undefined]]);
  });

  it('names only the lines that mean something', () => {
    const yes = { from_node: 'a', from_port: 'true', to_node: 'b', to_port: 'in' };
    const next = { from_node: 'b', from_port: 'out', to_node: 'c', to_port: 'in' };
    const failed = { from_node: 'b', from_port: 'on_error', to_node: 'c', to_port: 'in' };
    const doc = { nodes: [], edges: [yes, next, failed] };
    expect(words.ways(doc)).toEqual({ [edgeKey(yes)]: 'flowWords.ways.true', [edgeKey(failed)]: 'flowWords.ways.on_error' });
    expect(Object.keys(words.ways(doc, port => port === 'on_error'))).toEqual([edgeKey(failed)]);
  });
});

it('a schedule is read as the words for times expect it', () => {
  expect([
    { cron: '0 9 * * 1' }, { every_minutes: 15 }, { daily_at: '9:05' }, { daily_at: '09:00', weekdays: [1, 3] }, { daily_at: '09:00', weekdays: [1, 2, 3, 4, 5, 6, 7] }, { daily_at: 'noon' }, {}, null,
  ].map(scheduleCode)).toEqual(['0 9 * * 1', 'every 15 min', '5 9 * * *', '0 9 * * 1,3', '0 9 * * *', null, null, null]);
});
