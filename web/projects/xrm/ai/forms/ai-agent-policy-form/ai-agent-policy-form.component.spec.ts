import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { testChoice, testField } from '../../../testing/list';
import { openInTest } from '../../../testing/page';
import { recordProviders } from '../../../testing/record';
import { AiAgentPolicyFormComponent } from './ai-agent-policy-form.component';

const ACTIONS = [{ id: 'record.get', risk: 'Read' }, { id: 'record.update', risk: 'Reversible' }, { id: 'email.send', risk: 'Consequential' }];
const LISTS: Record<string, unknown[]> = { ai_capability_pack: [{ id: 'k1', name: 'Support', action_ids: '["record.get","record.update"]' }], knowledge_data_source: [{ id: 'q1', name: 'Handbook' }, { id: 'q2', name: null }] };
const fields = (more: Partial<FieldSchema> = {}): FieldSchema[] => [
  testField('name'), testChoice('risk_ceiling', ['read', 'reversible', 'consequential']), { ...testChoice('allowed_action_ids', ACTIONS.map(one => one.id), true), ...more },
  testField('capability_pack_refs'), testField('knowledge_source_refs'),
];

async function open(data: Record<string, unknown> | null, more: Partial<FieldSchema> = {}) {
  const record = recordProviders({ entity: 'ai_agent_policy', name: 'Policy', fields: fields(more), data: { name: 'Careful', risk_ceiling: 'reversible', ...data } }, {
    '/api/v1/actions': () => of({ items: ACTIONS }),
    'post /api/v1/query/execute': body => of({ data: { records: LISTS[(body as { entity: string }).entity] ?? [] } }),
  });
  TestBed.configureTestingModule({ providers: record.providers });
  const page = await openInTest(AiAgentPolicyFormComponent, { name: 'ai_agent_policy', id: data ? 'r1' : null });
  const on = (part: string) => page.find<HTMLInputElement>(`[data-restrict="${part}"]`).checked;
  const edit = () => page.press('[data-testid="entity-edit"]');
  const save = async () => { await page.submit('form'); return record.patch.mock.calls.at(-1)?.[1]; };
  return { ...page, ...record, on, edit, save, held: (name: string) => page.fixture.componentInstance.form().get(name)?.value as unknown };
}

describe('The form of an agent’s policy', () => {
  // regression: "nothing" once read as "not narrowed" would open a policy somebody had closed.
  it('tells no list apart from an empty one', async () => {
    const page = await open({ allowed_action_ids: [], knowledge_source_refs: null });
    expect(page.on('actions')).toBe(true);
    expect(page.has('[data-nothing="actions"]')).toBe(true);
    expect(page.on('sources')).toBe(false);
  });

  it('does so the other way round', async () => {
    const page = await open({ allowed_action_ids: null, knowledge_source_refs: '[]' });
    expect(page.on('actions')).toBe(false);
    expect(page.on('sources')).toBe(true);
    expect(page.has('[data-nothing="sources"]')).toBe(true);
  });

  it('starts a new policy with nothing allowed', async () => {
    const page = await open(null);
    expect(page.on('actions')).toBe(true);
    expect(page.has('[data-nothing="actions"]')).toBe(true);
    expect(page.held('allowed_action_ids')).toEqual([]);
  });

  it('saves the ticked actions as a list, and brings them back after switching off and on', async () => {
    const page = await open({ allowed_action_ids: ['record.get'], knowledge_source_refs: null });
    // It opens to be read.
    expect(page.find<HTMLInputElement>('[data-restrict="sources"]').disabled).toBe(true);
    await page.edit();
    expect(page.find<HTMLInputElement>('[data-restrict="sources"]').disabled).toBe(false);
    await page.press('[data-pick="record.update"]');
    expect(page.held('allowed_action_ids')).toEqual(['record.get', 'record.update']);
    await page.press('[data-restrict="actions"]');
    expect(page.held('allowed_action_ids')).toBeNull();
    await page.press('[data-restrict="actions"]');
    expect(await page.save()).toEqual({ allowed_action_ids: ['record.get', 'record.update'] });
  });

  it('keeps the packs and the knowledge as the texts they are stored as', async () => {
    const page = await open({ allowed_action_ids: [], knowledge_source_refs: '["q1"]' });
    await page.edit();
    await page.press('[data-pack="k1"]');
    // A pack allows something: the list is no longer empty.
    expect(page.has('[data-nothing="actions"]')).toBe(false);
    await page.press('[data-source="q2"]');
    await page.press('[data-source="q1"]');
    expect(await page.save()).toEqual({ capability_pack_refs: '["k1"]', knowledge_source_refs: '["q2"]' });
    await page.edit();
    await page.press('[data-pack="k1"]');
    expect(page.held('capability_pack_refs')).toBeNull();
  });

  // regression: a field the reader may not change was read as "not narrowed".
  it('shows what is allowed to somebody who may not change it', async () => {
    const page = await open({ allowed_action_ids: ['record.get'] }, { is_read_only: true } as Partial<FieldSchema>);
    await page.edit();
    expect(page.on('actions')).toBe(true);
    expect(page.find<HTMLInputElement>('[data-restrict="actions"]').disabled).toBe(true);
    expect(page.find<HTMLInputElement>('[data-pick="record.get"]').checked).toBe(true);
    expect(page.find<HTMLInputElement>('[data-pick="record.get"]').disabled).toBe(true);
  });

  it('points at what lies beyond the policy’s limit', async () => {
    const page = await open({ allowed_action_ids: ['email.send'] });
    expect(page.has('[data-risk="consequential"] [data-beyond]')).toBe(true);
    expect(page.has('[data-risk="reversible"] [data-beyond]')).toBe(false);
  });
});
