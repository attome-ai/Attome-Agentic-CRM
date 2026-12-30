import { describe, expect, it, vi } from 'vitest';

import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { StepSetting } from '../flow-steps';
import { FlowLists } from './flow-lists';
import { StepSettingComponent, type StepScene, askedValues } from './step-setting.component';

// One setting of a step: how it is asked for, and what comes of an answer.

/** Asks for a setting; what is answered is set, as the settings do it. */
async function ask(setting: StepSetting, scene: Partial<StepScene> = {}, answers: Record<string, unknown> = {}) {
  const server = adminPage('/api/v1/', answers, { providers: [FlowLists] });
  let around: StepScene = { step: 'wait', config: {}, entity: null, names: [], targets: [], mails: [], ...scene };
  const page = await openInTest(StepSettingComponent, { setting, inputId: 'it', scene: around });
  const changed = vi.fn();
  page.fixture.componentInstance.changed.subscribe(change => {
    changed(change.value, change.typing);
    around = { ...around, config: { ...around.config, [change.key]: change.value } };
    page.fixture.componentRef.setInput('scene', around);
  });
  return { ...server, ...page, changed, last: () => changed.mock.lastCall?.[0], input: () => page.find<HTMLInputElement>('#it') };
}

describe('one setting of a step', () => {
  it('is a text that is nothing once it is emptied', async () => {
    const page = await ask({ key: 'subject', as: 'text' });
    await page.type('#it', 'Welcome');
    expect(page.changed).toHaveBeenLastCalledWith('Welcome', true);
    await page.type('#it', '');
    expect(page.last()).toBeUndefined();
    // Leaving it ends one step to undo.
    const settled = vi.fn();
    page.fixture.componentInstance.settled.subscribe(settled);
    page.input().dispatchEvent(new Event('focusout', { bubbles: true }));
    expect(settled).toHaveBeenCalledOnce();
  });

  it('shows what counts while nothing is given, and writes none of it down', async () => {
    const page = await ask({ key: 'action_type', as: 'code', default: 'workflow.approval' });
    expect([page.input().placeholder, page.input().value, page.changed.mock.calls.length]).toEqual(['workflow.approval', '', 0]);
  });

  it('is a number within its limits', async () => {
    const page = await ask({ key: 'batch_size', as: 'number', min: 1, max: 100, default: 100 });
    await page.type('#it', '20');
    expect(page.last()).toBe(20);
    await page.type('#it', '500');
    expect(page.last()).toBe(100);
    await page.type('#it', '');
    expect(page.last()).toBeUndefined();
  });

  it('is a switch that keeps only what differs from the usual', async () => {
    const usuallyOff = await ask({ key: 'is_global', as: 'yes', default: false });
    usuallyOff.input().click();
    expect(usuallyOff.last()).toBe(true);
    await usuallyOff.settle();
    usuallyOff.input().click();
    expect(usuallyOff.last()).toBeUndefined();
  });

  it('is one of a few, with one that is not known here kept', async () => {
    const page = await ask({ key: 'on_conflict', as: 'choice', default: 'retry_fresh', choices: ['retry_fresh', 'stop'] }, { config: { on_conflict: 'later' } });
    const options = [...page.page.querySelectorAll<HTMLOptionElement>('#it option')];
    expect([options.map(one => one.value), options.find(one => one.selected)?.value]).toEqual([['retry_fresh', 'stop', 'later'], 'later']);
    await page.type('#it', 'stop', 'change');
    expect(page.last()).toBe('stop');
  });

  it('is a line for each of several, as they are typed', async () => {
    const page = await ask({ key: 'routes', as: 'words' });
    await page.type('#it', 'Sales\n\n Support ');
    expect(page.last()).toEqual(['Sales', 'Support']);
    expect(page.input().value).toBe('Sales\n\n Support ');
    await page.type('#it', '  ');
    expect(page.last()).toBeUndefined();
  });

  it('is a moment in the reader\'s time', async () => {
    const page = await ask({ key: 'resume_at', as: 'moment' }, { config: { resume_at: '2026-12-31T08:00:00Z' } });
    expect(page.input().value).toBe('2026-12-31T08:00');
    await page.type('#it', '2027-01-04T09:30', 'change');
    expect(new Date(page.last()).toISOString()).toBe('2027-01-04T09:30:00.000Z');
  });

  it('is written as it is stored where there is no better way, and says when it cannot be read', async () => {
    const page = await ask({ key: 'config', as: 'json' });
    await page.type('#it', '{ "a": ');
    expect([page.input().getAttribute('aria-invalid'), page.changed.mock.calls.length]).toEqual(['true', 0]);
    await page.type('#it', '{ "a": 1 }');
    expect([page.last(), page.has('.field-error'), page.input().value]).toEqual([{ a: 1 }, false, '{ "a": 1 }']);
  });

  it('takes a name that comes in where the text is being written', async () => {
    const names = [{ value: 'record_id', label: 'The record' }];
    const text = await ask({ key: 'body_text', as: 'long' }, { step: 'send_notification', names, config: { body_text: 'See  now' } });
    const area = text.find<HTMLTextAreaElement>('#it');
    area.setSelectionRange(4, 4);
    await text.press('[data-chip="record_id"]');
    expect(text.changed).toHaveBeenLastCalledWith('See {{record_id}} now', false);
  });

  it('takes the bare name into a rule', async () => {
    const page = await ask({ key: 'expression', as: 'rule' }, { step: 'condition', names: [{ value: 'operation', label: 'What happened' }] });
    await page.press('[data-chip="operation"]');
    expect(page.last()).toBe('operation');
  });

  it('is one record, and what happens to it', async () => {
    const page = await ask({ key: 'condition', as: 'match' }, { step: 'wait_for_event', entity: 'lead' });
    page.part(RecordPickerComponent).value.set('l-1');
    await page.settle();
    expect(page.last()).toEqual({ record_id: 'l-1' });
    await page.type('[data-part="operation"]', 'delete', 'change');
    expect(page.last()).toEqual({ record_id: 'l-1', operation: 'delete' });
    page.part(RecordPickerComponent).value.set(null);
    await page.settle();
    await page.type('[data-part="operation"]', '', 'change');
    expect(page.last()).toBeUndefined();
  });

  // negative
  it('asks for the record type first where it takes one of its records', async () => {
    const page = await ask({ key: 'condition', as: 'match' }, { step: 'wait_for_event' });
    expect([page.text('.hint'), page.has('xrm-record-picker')]).toEqual(['flowDesigner.typeFirst', false]);
  });

  it('offers the emails that were sent before, and says when one is gone', async () => {
    const page = await ask({ key: 'node_id', as: 'step' }, { step: 'marketing.engagement', config: { node_id: 'old' }, mails: [{ value: 'mail', label: 'Send email 1' }] });
    expect([...page.page.querySelectorAll('#it option')].map(one => one.textContent)).toEqual(['Send email 1', 'flowDesigner.stepGone']);
    await page.type('#it', 'mail', 'change');
    expect(page.last()).toBe('mail');
  });
});

describe('a setting that is chosen from a list', () => {
  it('goes by the names people know', async () => {
    const flows = [{ id: 'f1', logicalname: 'follow_up', name: 'Follow up', published_version: 2 }, { id: 'f2', logicalname: 'child', name: 'Another one', published_version: null }];
    const page = await ask({ key: 'definition_logicalname', as: 'flow', required: true }, { step: 'sub_workflow' }, { 'workflow/definitions': flows });
    page.input().click();
    await page.settle();
    expect([...document.querySelectorAll('[role="option"]')].map(one => one.textContent?.replace(/\s+/g, ' ').trim())).toEqual([expect.stringMatching(/^Another one ?flowDesigner\.notPublished$/), 'Follow up']);
    await page.choose('#it', 'follow_up');
    expect(page.last()).toBe('follow_up');
  });

  it('takes a typed name when the list cannot be read', async () => {
    // `post query/execute` is not answered: no list.
    const page = await ask({ key: 'system', as: 'system', required: true }, { step: 'connector' }, { 'post query/execute': null });
    expect(page.text('.hint')).toBe('flowDesigner.typeIt');
    await page.type('#it', 'Zatca');
    page.input().dispatchEvent(new Event('blur'));
    await page.settle();
    expect(page.last()).toBe('Zatca');
  });

  // negative
  it('takes no typed name where only an id would do', async () => {
    const page = await ask({ key: 'for_each_record_of', as: 'list' }, { step: 'trigger' });
    expect(page.text('.hint')).toBe('flowDesigner.listFailed');
  });

  it('asks for what the chosen action wants to know', async () => {
    const doc = { input_schema: { properties: { vat_number: { type: 'string', title: 'VAT number', description: '15 digits' }, strict: { type: 'boolean' } }, required: ['vat_number'] } };
    const page = await ask({ key: 'args', as: 'values' }, { step: 'custom_action', config: { action: 'custom.check_vat' } }, {
      'admin/model/custom_action': [{ id: 'a1', name: 'check_vat', title: 'Check a VAT number', published: true }], 'admin/model/custom_action/a1': { doc },
    });
    expect(page.text('[data-value="vat_number"]')).toContain('15 digits');
    await page.type('[data-value="vat_number"] [data-part="value"]', '300000000000003');
    expect(page.last()).toEqual({ vat_number: '300000000000003' });
  });
});

it('an action and an event say what they ask for in their own ways', () => {
  expect(askedValues({ input_schema: { properties: { depth: { type: 'integer' }, tags: { type: 'array' } }, required: ['depth'] } })).toEqual([
    { name: 'depth', label: 'Depth', kind: 'number', note: '', required: true }, { name: 'tags', label: 'Tags', kind: null, note: '', required: false },
  ]);
  expect(askedValues({ attributes: { order_no: { type: 'text', required: true } } })).toEqual([{ name: 'order_no', label: 'Order no', kind: 'text', note: '', required: true }]);
  expect([askedValues(null), askedValues({ input_schema: [] })]).toEqual([[], []]);
});
